/**
 * A seller's private notes on an account or a deal (Inflect Business P05.1b).
 *
 * A private note is its author's alone. It is a row of `CrmPrivateNote`,
 * never a timeline entry: the timeline is the account's shared history, and a
 * note kept apart from it cannot reach a shared list, a notification, an
 * export or another person's screen by being in the wrong table. The row
 * policy `crm_private_note_author` hides every note from everybody but its
 * author, the OWNER included, and refuses writing one in anybody else's name;
 * every read here names the author as well.
 *
 * Keeping one takes `crm.accounts_manage` and seeing the account (a private
 * account is its owner's alone). The text is encrypted and sanitised as plain
 * text, and goes into no audit row.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, runInTenantReadContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, forbidden, notFound } from '@/lib/errors/types';
import { assertCrm, isRecordId, visibleDealWhere, visibleRecordWhere } from './policy';
import { crmText, pageSize } from './records';

export interface CrmPrivateNoteView {
    id: string;
    accountId: string;
    dealId: string | null;
    body: string;
    createdAt: Date;
    updatedAt: Date;
}

const noteSelect = {
    id: true,
    accountId: true,
    dealId: true,
    body: true,
    createdAt: true,
    updatedAt: true,
} as const;

function noteText(value: string | null | undefined): string {
    const body = crmText(value);
    if (!body) throw badRequest('The note is empty.', { reason: 'CRM_NOTE_EMPTY' });
    return body;
}

function author(ctx: RequestContext): string {
    if (!ctx.userId) throw forbidden('A private note belongs to a person.', { reason: 'CRM_PRIVATE_NOTE_NEEDS_PERSON' });
    return ctx.userId;
}

async function assertVisibleAccount(db: PrismaTx, ctx: RequestContext, accountId: string): Promise<void> {
    if (!isRecordId(accountId)) throw notFound('Account not found.', { reason: 'CRM_ACCOUNT_NOT_FOUND' });
    const account = await db.crmAccount.findFirst({
        where: { id: accountId, tenantId: ctx.tenantId, ...visibleRecordWhere(ctx) },
        select: { id: true },
    });
    if (!account) throw notFound('Account not found.', { reason: 'CRM_ACCOUNT_NOT_FOUND' });
}

async function assertDealAtAccount(db: PrismaTx, ctx: RequestContext, dealId: string, accountId: string): Promise<void> {
    if (!isRecordId(dealId)) throw notFound('Deal not found.', { reason: 'CRM_DEAL_NOT_FOUND' });
    const deal = await db.crmDeal.findFirst({
        where: { id: dealId, tenantId: ctx.tenantId, ...visibleDealWhere(ctx) },
        select: { accountId: true },
    });
    if (!deal) throw notFound('Deal not found.', { reason: 'CRM_DEAL_NOT_FOUND' });
    if (deal.accountId !== accountId) {
        throw badRequest('That deal is at another account.', { reason: 'CRM_TASK_DEAL_NOT_AT_ACCOUNT' });
    }
}

/** Keep a private note on an account, or on one of its deals. */
export async function addCrmPrivateNote(
    ctx: RequestContext,
    input: { accountId: string; dealId?: string | null; text: string },
): Promise<CrmPrivateNoteView> {
    await assertCrm(ctx, 'accounts_manage', 'CrmAccount', isRecordId(input.accountId) ? input.accountId : '-');
    const authorUserId = author(ctx);
    const body = noteText(input.text);
    return runInTenantContext(ctx, async (db) => {
        await assertVisibleAccount(db, ctx, input.accountId);
        if (input.dealId) await assertDealAtAccount(db, ctx, input.dealId, input.accountId);
        const note = await db.crmPrivateNote.create({
            data: {
                tenantId: ctx.tenantId,
                authorUserId,
                accountId: input.accountId,
                dealId: input.dealId ?? null,
                body,
            },
            select: noteSelect,
        });
        await logEvent(db, ctx, {
            action: 'CRM_PRIVATE_NOTE_ADDED',
            entityType: 'CrmPrivateNote',
            entityId: note.id,
            details: 'Private note added',
            detailsJson: { category: 'custom', event: 'crm_private_note_added', accountId: input.accountId },
        });
        return note;
    });
}

/** The caller's own private notes on an account (or one deal), newest first. */
export async function listCrmPrivateNotes(
    ctx: RequestContext,
    query: { accountId: string; dealId?: string | null; limit?: number; cursor?: string | null },
): Promise<{ items: CrmPrivateNoteView[]; nextCursor: string | null }> {
    await assertCrm(ctx, 'view', 'CrmAccount', isRecordId(query.accountId) ? query.accountId : '-');
    const authorUserId = author(ctx);
    const take = pageSize(query.limit);
    return runInTenantReadContext(ctx, async (db) => {
        await assertVisibleAccount(db, ctx, query.accountId);
        const rows = await db.crmPrivateNote.findMany({
            where: {
                tenantId: ctx.tenantId,
                authorUserId,
                accountId: query.accountId,
                ...(query.dealId ? { dealId: query.dealId } : {}),
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: take + 1,
            ...(query.cursor && isRecordId(query.cursor) ? { cursor: { id: query.cursor }, skip: 1 } : {}),
            select: noteSelect,
        });
        const items = rows.slice(0, take);
        return { items, nextCursor: rows.length > take ? items[items.length - 1].id : null };
    });
}

async function readOwnNote(db: PrismaTx, ctx: RequestContext, noteId: string): Promise<CrmPrivateNoteView> {
    const authorUserId = author(ctx);
    if (!isRecordId(noteId)) throw notFound('Note not found.', { reason: 'CRM_PRIVATE_NOTE_NOT_FOUND' });
    const note = await db.crmPrivateNote.findFirst({
        where: { id: noteId, tenantId: ctx.tenantId, authorUserId, account: visibleRecordWhere(ctx) },
        select: noteSelect,
    });
    // Somebody else's note is not found: whether it exists is theirs to know.
    if (!note) throw notFound('Note not found.', { reason: 'CRM_PRIVATE_NOTE_NOT_FOUND' });
    return note;
}

/** Rewrite one of the caller's private notes. */
export async function updateCrmPrivateNote(ctx: RequestContext, noteId: string, text: string): Promise<CrmPrivateNoteView> {
    await assertCrm(ctx, 'accounts_manage', 'CrmPrivateNote', isRecordId(noteId) ? noteId : '-');
    const body = noteText(text);
    return runInTenantContext(ctx, async (db) => {
        const note = await readOwnNote(db, ctx, noteId);
        if (note.body === body) return note;
        await db.crmPrivateNote.updateMany({
            where: { id: note.id, tenantId: ctx.tenantId, authorUserId: author(ctx) },
            data: { body },
        });
        await logEvent(db, ctx, {
            action: 'CRM_PRIVATE_NOTE_CHANGED',
            entityType: 'CrmPrivateNote',
            entityId: note.id,
            details: 'Private note changed',
            detailsJson: { category: 'custom', event: 'crm_private_note_changed', accountId: note.accountId },
        });
        return readOwnNote(db, ctx, note.id);
    });
}

/** Remove one of the caller's private notes. */
export async function deleteCrmPrivateNote(ctx: RequestContext, noteId: string): Promise<{ id: string }> {
    await assertCrm(ctx, 'accounts_manage', 'CrmPrivateNote', isRecordId(noteId) ? noteId : '-');
    return runInTenantContext(ctx, async (db) => {
        const note = await readOwnNote(db, ctx, noteId);
        await db.crmPrivateNote.deleteMany({ where: { id: note.id, tenantId: ctx.tenantId, authorUserId: author(ctx) } });
        await logEvent(db, ctx, {
            action: 'CRM_PRIVATE_NOTE_DELETED',
            entityType: 'CrmPrivateNote',
            entityId: note.id,
            details: 'Private note removed',
            detailsJson: { category: 'custom', event: 'crm_private_note_deleted', accountId: note.accountId },
        });
        return { id: note.id };
    });
}
