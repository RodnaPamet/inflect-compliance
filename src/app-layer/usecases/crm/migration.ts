/**
 * CRM's migration API (Inflect Business P13.1a), contract `inflect-crm-migration/1`.
 *
 * Two reads, both behind `crm.import` (the key that already moves records INTO
 * CRM moves them out, so no new authority is minted; a person or an API key
 * with the `crm:admin` scope holds it):
 *
 *   - `readCrmMigrationPage` — one page of one kind, in id order after a
 *     cursor. Six kinds are the owner export's own readers
 *     (`readCrmExportPage`); `leads` reads only the leads the caller may see
 *     (`visibleLeadWhere`, where the owner export reads them whole), and the
 *     two kinds `/1` adds carry no text: `timeline-links` names records and a
 *     kind, `documents` names a stored PDF by size and SHA-256.
 *   - `readCrmMigrationSummary` — the reconciliation figures, counted by the
 *     database with the SAME visibility as the pages but by aggregate, never
 *     by reading the pages. A client recomputes them from what it received
 *     (`summarizeCrmMigrationRows`) and compares (`compareCrmMigrationSummaries`).
 *
 * Every read is audited (kind and page size, never a value), because a full
 * export is the widest read CRM allows.
 */
import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest } from '@/lib/errors/types';
import { minorUnitDigits } from '@/lib/crm/money';
import {
    CRM_MIGRATION_CONTRACT,
    CRM_MIGRATION_KINDS,
    CRM_MIGRATION_NO_OWNER,
    documentDigestInput,
    isCrmMigrationKind,
    minorToDecimal,
    type CrmMigrationKind,
    type CrmMigrationSummary,
} from '@/lib/crm/migration';
import type { ModuleExportPage } from '@/lib/modules/export-types';
import { readCrmExportPage } from './owner-export';
import { assertCrm, visibleDealWhere, visibleLeadWhere, visiblePersonWhere, visibleRecordWhere } from './policy';

export const CRM_MIGRATION_PAGE_MAX = 500;
/** The stored documents one summary reads; past it the summary refuses. */
export const CRM_MIGRATION_DOCUMENTS_MAX = 100_000;

export interface CrmMigrationPage extends ModuleExportPage {
    contract: typeof CRM_MIGRATION_CONTRACT;
    kind: CrmMigrationKind;
}

function iso(value: Date | null): string | null {
    return value ? value.toISOString() : null;
}

function after(cursor: string | null): { id?: { gt: string } } {
    return cursor ? { id: { gt: cursor } } : {};
}

function pageOf<T extends { id: string }>(rows: T[], take: number, toRow: (r: T) => Record<string, unknown>): ModuleExportPage {
    const more = rows.length > take;
    const kept = more ? rows.slice(0, take) : rows;
    return { rows: kept.map(toRow), nextCursor: more ? kept[kept.length - 1].id : null };
}

/** Each kind's visibility, one definition for the page and the summary. */
function wheres(ctx: RequestContext) {
    const tenantId = ctx.tenantId;
    const deal = visibleDealWhere(ctx);
    return {
        accounts: { tenantId, ...visibleRecordWhere(ctx) } satisfies Prisma.CrmAccountWhereInput,
        people: { tenantId, ...visiblePersonWhere(ctx) } satisfies Prisma.CrmPersonWhereInput,
        accountPeople: {
            tenantId, account: visibleRecordWhere(ctx), person: visiblePersonWhere(ctx),
        } satisfies Prisma.CrmAccountPersonWhereInput,
        leads: { tenantId, ...visibleLeadWhere(ctx) } satisfies Prisma.CrmLeadWhereInput,
        deals: { tenantId, ...deal } satisfies Prisma.CrmDealWhereInput,
        revisions: { tenantId, quote: { deal } } satisfies Prisma.CrmQuoteRevisionWhereInput,
        timeline: {
            tenantId,
            AND: [
                { OR: [{ accountId: null }, { account: visibleRecordWhere(ctx) }] },
                { OR: [{ personId: null }, { person: visiblePersonWhere(ctx) }] },
                { OR: [{ leadId: null }, { lead: visibleLeadWhere(ctx) }] },
            ],
        } satisfies Prisma.CrmTimelineEventWhereInput,
        documents: { tenantId, revision: { quote: { deal } } } satisfies Prisma.CrmQuoteDocumentWhereInput,
    };
}

async function readOwnKind(
    db: PrismaTx,
    ctx: RequestContext,
    kind: 'leads' | 'timeline-links' | 'documents',
    cursor: string | null,
    take: number,
): Promise<ModuleExportPage> {
    const w = wheres(ctx);
    const order = { id: 'asc' } as const;
    if (kind === 'leads') {
        const rows = await db.crmLead.findMany({
            where: { ...w.leads, ...after(cursor) },
            select: {
                id: true, status: true, source: true, companyName: true, personName: true, emailAddress: true,
                phoneNumber: true, companyNumber: true, companyJurisdiction: true, enquiry: true, ownerUserId: true,
                disqualifiedReason: true, convertedAccountId: true, convertedPersonId: true, convertedAt: true,
                createdAt: true, updatedAt: true,
            },
            orderBy: order,
            take: take + 1,
        });
        return pageOf(rows, take, (r) => ({
            id: r.id, status: r.status, source: r.source, companyName: r.companyName, personName: r.personName,
            emailAddress: r.emailAddress, phoneNumber: r.phoneNumber, companyNumber: r.companyNumber,
            companyJurisdiction: r.companyJurisdiction, enquiry: r.enquiry, ownerUserId: r.ownerUserId,
            disqualifiedReason: r.disqualifiedReason, convertedAccountId: r.convertedAccountId,
            convertedPersonId: r.convertedPersonId, convertedAt: iso(r.convertedAt),
            createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt),
        }));
    }
    if (kind === 'timeline-links') {
        const rows = await db.crmTimelineEvent.findMany({
            where: { ...w.timeline, ...after(cursor) },
            select: { id: true, kind: true, accountId: true, personId: true, leadId: true, actorUserId: true, createdAt: true },
            orderBy: order,
            take: take + 1,
        });
        return pageOf(rows, take, (r) => ({
            id: r.id, kind: r.kind, accountId: r.accountId, personId: r.personId, leadId: r.leadId,
            actorUserId: r.actorUserId, createdAt: iso(r.createdAt),
        }));
    }
    const rows = await db.crmQuoteDocument.findMany({
        where: { ...w.documents, ...after(cursor) },
        select: {
            id: true, quoteId: true, revisionId: true, locale: true, templateVersion: true, contentHash: true,
            sha256: true, sizeBytes: true, createdAt: true,
        },
        orderBy: order,
        take: take + 1,
    });
    return pageOf(rows, take, (r) => ({
        id: r.id, quoteId: r.quoteId, revisionId: r.revisionId, locale: r.locale, templateVersion: r.templateVersion,
        contentHash: r.contentHash, sha256: r.sha256, sizeBytes: r.sizeBytes, createdAt: iso(r.createdAt),
    }));
}

export async function readCrmMigrationPage(
    ctx: RequestContext,
    kind: string,
    cursor: string | null,
    take: number,
): Promise<CrmMigrationPage> {
    await assertCrm(ctx, 'import', 'CrmMigration', '-');
    if (!isCrmMigrationKind(kind)) {
        throw badRequest(`Unknown migration kind. Use one of: ${CRM_MIGRATION_KINDS.join(', ')}.`, { reason: 'CRM_MIGRATION_KIND_UNKNOWN' });
    }
    if (!Number.isInteger(take) || take < 1 || take > CRM_MIGRATION_PAGE_MAX) {
        throw badRequest(`A page holds 1 to ${CRM_MIGRATION_PAGE_MAX} rows.`, { reason: 'CRM_MIGRATION_PAGE_SIZE' });
    }
    return runInTenantContext(ctx, async (db) => {
        const page = kind === 'leads' || kind === 'timeline-links' || kind === 'documents'
            ? await readOwnKind(db, ctx, kind, cursor, take)
            : await readCrmExportPage(db, { tenantId: ctx.tenantId, userId: ctx.userId }, kind, cursor, take);
        await logEvent(db, ctx, {
            action: 'CRM_MIGRATION_PAGE_READ',
            entityType: 'CrmMigration',
            entityId: kind,
            details: 'CRM migration page read',
            detailsJson: {
                category: 'access', event: 'crm_migration_page_read', contract: CRM_MIGRATION_CONTRACT,
                kind, rows: page.rows.length, first: cursor === null, more: page.nextCursor !== null,
            },
        });
        return { contract: CRM_MIGRATION_CONTRACT, kind, ...page };
    });
}

function countsByKey<K extends string>(groups: readonly { key: K | null; n: number }[]): Record<string, number> {
    const out: Record<string, number> = {};
    for (const g of groups) {
        const key = g.key ?? CRM_MIGRATION_NO_OWNER;
        out[key] = (out[key] ?? 0) + g.n;
    }
    return out;
}

function totalsByCurrency(groups: readonly { currency: string; sum: number | null }[]): Record<string, string> {
    const out: Record<string, string> = {};
    for (const g of groups) out[g.currency] = minorToDecimal(BigInt(g.sum ?? 0), minorUnitDigits(g.currency));
    return out;
}

export async function readCrmMigrationSummary(ctx: RequestContext): Promise<CrmMigrationSummary> {
    await assertCrm(ctx, 'import', 'CrmMigration', '-');
    const w = wheres(ctx);
    return runInTenantContext(ctx, async (db) => {
        const [accounts, people, accountPeople, leads, deals, revisions, timeline, documents] = await Promise.all([
            db.crmAccount.groupBy({ by: ['ownerUserId'], where: w.accounts, _count: { _all: true } }),
            db.crmPerson.groupBy({ by: ['ownerUserId'], where: w.people, _count: { _all: true } }),
            db.crmAccountPerson.count({ where: w.accountPeople }),
            db.crmLead.groupBy({ by: ['ownerUserId'], where: w.leads, _count: { _all: true } }),
            db.crmDeal.groupBy({ by: ['ownerUserId'], where: w.deals, _count: { _all: true } }),
            db.crmQuoteRevision.groupBy({ by: ['currency'], where: w.revisions, _count: { _all: true }, _sum: { grossMinor: true } }),
            db.crmTimelineEvent.groupBy({ by: ['kind'], where: w.timeline, _count: { _all: true } }),
            db.crmQuoteDocument.aggregate({ where: w.documents, _count: { _all: true }, _sum: { sizeBytes: true } }),
        ]);
        const [dealTotals, linkedAccount, linkedPerson, linkedLead] = await Promise.all([
            db.crmDeal.groupBy({ by: ['currency'], where: w.deals, _sum: { amountMinor: true } }),
            db.crmTimelineEvent.count({ where: { ...w.timeline, accountId: { not: null } } }),
            db.crmTimelineEvent.count({ where: { ...w.timeline, personId: { not: null } } }),
            db.crmTimelineEvent.count({ where: { ...w.timeline, leadId: { not: null } } }),
        ]);
        const documentCount = documents._count._all;
        if (documentCount > CRM_MIGRATION_DOCUMENTS_MAX) {
            throw badRequest('Too many stored documents to summarise in one read.', { reason: 'CRM_MIGRATION_DOCUMENTS_TOO_MANY' });
        }
        const docs = await db.crmQuoteDocument.findMany({
            where: w.documents, select: { id: true, sha256: true }, orderBy: { id: 'asc' }, take: CRM_MIGRATION_DOCUMENTS_MAX,
        });
        const owners = (rows: readonly { ownerUserId: string | null; _count: { _all: number } }[]) =>
            countsByKey(rows.map((r) => ({ key: r.ownerUserId, n: r._count._all })));
        const sum = (rows: readonly { _count: { _all: number } }[]) => rows.reduce((n, r) => n + r._count._all, 0);
        const byKind: Record<string, number> = {};
        for (const t of timeline) byKind[t.kind] = t._count._all;

        const summary: CrmMigrationSummary = {
            contract: CRM_MIGRATION_CONTRACT,
            counts: {
                accounts: sum(accounts),
                people: sum(people),
                'account-people': accountPeople,
                leads: sum(leads),
                deals: sum(deals),
                'quote-revisions': sum(revisions),
                'timeline-links': sum(timeline),
                documents: documentCount,
            },
            owners: { accounts: owners(accounts), people: owners(people), leads: owners(leads), deals: owners(deals) },
            currencyTotals: {
                deals: totalsByCurrency(dealTotals.map((d) => ({ currency: d.currency, sum: d._sum.amountMinor }))),
                quoteRevisionsGross: totalsByCurrency(revisions.map((r) => ({ currency: r.currency, sum: r._sum.grossMinor }))),
            },
            timeline: { byKind, linkedTo: { account: linkedAccount, person: linkedPerson, lead: linkedLead } },
            documents: {
                count: documentCount,
                totalBytes: documents._sum.sizeBytes ?? 0,
                digest: createHash('sha256').update(documentDigestInput(docs)).digest('hex'),
            },
        };
        await logEvent(db, ctx, {
            action: 'CRM_MIGRATION_SUMMARY_READ',
            entityType: 'CrmMigration',
            entityId: 'summary',
            details: 'CRM migration summary read',
            detailsJson: { category: 'access', event: 'crm_migration_summary_read', contract: CRM_MIGRATION_CONTRACT },
        });
        return summary;
    });
}
