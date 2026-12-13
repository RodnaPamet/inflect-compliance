/**
 * CRM timeline (Inflect Business P03.1): what happened to an account, a
 * person or a lead, and the notes sellers keep about them. Append only: an
 * entry is never changed or deleted by the application (trigger and grant in
 * the migration). A note's text is encrypted and sanitised as plain text.
 */
import type { CrmTimelineKind, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, notFound } from '@/lib/errors/types';
import {
    assertCrm,
    assertMayEditRecord,
    assertMayWorkLead,
    visibleLeadWhere,
    visiblePersonWhere,
    visibleRecordWhere,
} from './policy';
import { appendTimeline, crmText, pageSize } from './records';

/** The record a timeline belongs to: exactly one. */
export type CrmTimelineSubject = { accountId: string } | { personId: string } | { leadId: string };

export interface CrmTimelineEntry {
    id: string;
    kind: CrmTimelineKind;
    accountId: string | null;
    personId: string | null;
    leadId: string | null;
    actorUserId: string | null;
    body: string | null;
    data: Prisma.JsonValue | null;
    createdAt: Date;
}

type Resolved = { column: 'accountId' | 'personId' | 'leadId'; id: string; entity: 'CrmAccount' | 'CrmPerson' | 'CrmLead' };

function resolveSubject(subject: CrmTimelineSubject): Resolved {
    const keys = Object.keys(subject).filter((k) => (subject as Record<string, unknown>)[k]);
    if (keys.length !== 1) {
        throw badRequest('Name exactly one account, person or lead.', { reason: 'CRM_TIMELINE_SUBJECT' });
    }
    if ('accountId' in subject) return { column: 'accountId', id: subject.accountId, entity: 'CrmAccount' };
    if ('personId' in subject) return { column: 'personId', id: subject.personId, entity: 'CrmPerson' };
    return { column: 'leadId', id: subject.leadId, entity: 'CrmLead' };
}

/** The subject, if the caller may see it; a record they may not see is not found. */
async function readVisibleSubject(
    db: PrismaTx,
    ctx: RequestContext,
    s: Resolved,
): Promise<{ id: string; visibility?: string; ownerUserId: string | null }> {
    if (s.column === 'accountId') {
        const row = await db.crmAccount.findFirst({
            where: { id: s.id, tenantId: ctx.tenantId, ...visibleRecordWhere(ctx) },
            select: { id: true, visibility: true, ownerUserId: true },
        });
        if (!row) throw notFound('Account not found.', { reason: 'CRM_ACCOUNT_NOT_FOUND' });
        return row;
    }
    if (s.column === 'personId') {
        const row = await db.crmPerson.findFirst({
            where: { id: s.id, tenantId: ctx.tenantId, ...visiblePersonWhere(ctx) },
            select: { id: true, visibility: true, ownerUserId: true },
        });
        if (!row) throw notFound('Person not found.', { reason: 'CRM_PERSON_NOT_FOUND' });
        return row;
    }
    const row = await db.crmLead.findFirst({
        where: { id: s.id, tenantId: ctx.tenantId, ...visibleLeadWhere(ctx) },
        select: { id: true, ownerUserId: true },
    });
    if (!row) throw notFound('Lead not found.', { reason: 'CRM_LEAD_NOT_FOUND' });
    return row;
}

/** One record's timeline, newest first. */
export async function listCrmTimeline(
    ctx: RequestContext,
    subject: CrmTimelineSubject,
    page: { limit?: number; cursor?: string } = {},
): Promise<{ items: CrmTimelineEntry[]; nextCursor: string | null }> {
    const s = resolveSubject(subject);
    await assertCrm(ctx, 'view', s.entity, s.id);
    const take = pageSize(page.limit);
    return runInTenantContext(ctx, async (db) => {
        await readVisibleSubject(db, ctx, s);
        const rows = await db.crmTimelineEvent.findMany({
            where: { tenantId: ctx.tenantId, [s.column]: s.id },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: take + 1,
            ...(page.cursor ? { cursor: { id: page.cursor }, skip: 1 } : {}),
            select: {
                id: true,
                kind: true,
                accountId: true,
                personId: true,
                leadId: true,
                actorUserId: true,
                body: true,
                dataJson: true,
                createdAt: true,
            },
        });
        const items = rows.slice(0, take).map(({ dataJson, ...rest }) => ({ ...rest, data: dataJson }));
        return { items, nextCursor: rows.length > take ? items[items.length - 1].id : null };
    });
}

/**
 * Keep a note on a record. On a lead it takes working the lead; on an account
 * or a person, `crm.accounts_manage` and being allowed to change the record.
 */
export async function addCrmNote(
    ctx: RequestContext,
    subject: CrmTimelineSubject,
    text: string,
): Promise<{ id: string }> {
    const s = resolveSubject(subject);
    await assertCrm(ctx, s.column === 'leadId' ? 'leads_manage' : 'accounts_manage', s.entity, s.id);
    const body = crmText(text);
    if (!body) throw badRequest('The note is empty.', { reason: 'CRM_NOTE_EMPTY' });
    return runInTenantContext(ctx, async (db) => {
        const record = await readVisibleSubject(db, ctx, s);
        if (s.column === 'leadId') {
            await assertMayWorkLead(ctx, record);
        } else {
            await assertMayEditRecord(ctx, s.entity as 'CrmAccount' | 'CrmPerson', {
                id: record.id,
                visibility: record.visibility ?? 'TEAM',
                ownerUserId: record.ownerUserId,
            });
        }
        const note = await appendTimeline(db, ctx, { kind: 'NOTE', [s.column]: s.id, body });
        await logEvent(db, ctx, {
            action: 'CRM_NOTE_ADDED',
            entityType: s.entity,
            entityId: s.id,
            details: 'Note added',
            detailsJson: { category: 'custom', event: 'crm_note_added', noteId: note.id },
        });
        return note;
    });
}
