/**
 * CRM's owner export (Inflect Business P12.2a), contract `inflect-crm-export/1`.
 *
 * The one reader of CRM's tables for the Platform owner export
 * (`src/app-layer/usecases/module-owner-export.ts`), reached only through the
 * module's declared exporter (`src/lib/modules/crm/exports.ts`). It is called
 * inside a READ ONLY transaction the platform opened, and writes nothing.
 *
 * ═══ WHAT A PAGE HOLDS ═══
 *
 * Records as the exporting person may see them, by CRM's own rules: a PRIVATE
 * account or person is its owner's alone, so another seller's private records
 * stay out (each owner exports their own), and a deal and its quotes go where
 * their account goes. Leads are exported whole: the exporter is the
 * workspace's owner, who sees every lead as a sales manager does.
 *
 * Every row names its record by id and keeps CRM's own values: amounts as
 * decimal text in the deal's or the revision's currency, times as ISO text.
 * `/1` holds the records only. Timelines, private notes, mail, bookings,
 * documents and consent history are not in it; a later contract adds a kind,
 * never a column to an existing one.
 *
 * ═══ PAGES ═══
 *
 * Each kind is read in id order after the cursor, one row past the page, so
 * a page knows whether another follows. A cursor is the last id of the page
 * before.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { internal } from '@/lib/errors/types';
import { formatMinorAsDecimal } from '@/lib/crm/money';
import { CRM_EXPORT_KINDS, type CrmExportKind } from '@/lib/modules/crm/exports';
import type { ModuleExportPage, ModuleExportScope } from '@/lib/modules/export-types';
import { visibleDealWhere, visiblePersonWhere, visibleRecordWhere } from './policy';

function isCrmExportKind(kind: string): kind is CrmExportKind {
    return (CRM_EXPORT_KINDS as readonly string[]).includes(kind);
}

function iso(value: Date | null): string | null {
    return value ? value.toISOString() : null;
}

function after(cursor: string | null): { id?: { gt: string } } {
    return cursor ? { id: { gt: cursor } } : {};
}

function page<T extends { id: string }>(rows: T[], take: number, toRow: (r: T) => Record<string, unknown>): ModuleExportPage {
    const more = rows.length > take;
    const kept = more ? rows.slice(0, take) : rows;
    return { rows: kept.map(toRow), nextCursor: more ? kept[kept.length - 1].id : null };
}

export async function readCrmExportPage(
    db: PrismaTx,
    scope: ModuleExportScope,
    kind: string,
    cursor: string | null,
    take: number,
): Promise<ModuleExportPage> {
    if (!isCrmExportKind(kind)) throw internal(`Unknown CRM export kind: ${kind}`);
    const seer = { userId: scope.userId };
    const tenantId = scope.tenantId;
    const order = { id: 'asc' } as const;

    switch (kind) {
        case 'accounts': {
            const rows = await db.crmAccount.findMany({
                where: { tenantId, ...visibleRecordWhere(seer), ...after(cursor) },
                select: {
                    id: true, name: true, status: true, visibility: true, ownerUserId: true, source: true,
                    createdAt: true, updatedAt: true,
                    identifiers: {
                        select: { kind: true, jurisdiction: true, value: true, verified: true, verifiedAt: true },
                        orderBy: { id: 'asc' },
                        take: 50,
                    },
                },
                orderBy: order,
                take: take + 1,
            });
            return page(rows, take, (r) => ({
                id: r.id, name: r.name, status: r.status, visibility: r.visibility, ownerUserId: r.ownerUserId,
                source: r.source, createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt),
                identifiers: r.identifiers.map((i) => ({
                    kind: i.kind, jurisdiction: i.jurisdiction, value: i.value, verified: i.verified, verifiedAt: iso(i.verifiedAt),
                })),
            }));
        }
        case 'people': {
            const rows = await db.crmPerson.findMany({
                where: { tenantId, ...visiblePersonWhere(seer), ...after(cursor) },
                select: {
                    id: true, fullName: true, emailAddress: true, phoneNumber: true, visibility: true, ownerUserId: true,
                    source: true, createdAt: true, updatedAt: true,
                },
                orderBy: order,
                take: take + 1,
            });
            return page(rows, take, (r) => ({
                id: r.id, fullName: r.fullName, emailAddress: r.emailAddress, phoneNumber: r.phoneNumber,
                visibility: r.visibility, ownerUserId: r.ownerUserId, source: r.source,
                createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt),
            }));
        }
        case 'account-people': {
            const rows = await db.crmAccountPerson.findMany({
                where: {
                    tenantId,
                    account: visibleRecordWhere(seer),
                    person: visiblePersonWhere(seer),
                    ...after(cursor),
                },
                select: { id: true, accountId: true, personId: true, role: true, createdAt: true },
                orderBy: order,
                take: take + 1,
            });
            return page(rows, take, (r) => ({
                id: r.id, accountId: r.accountId, personId: r.personId, role: r.role, createdAt: iso(r.createdAt),
            }));
        }
        case 'leads': {
            const rows = await db.crmLead.findMany({
                where: { tenantId, ...after(cursor) },
                select: {
                    id: true, status: true, source: true, companyName: true, personName: true, emailAddress: true,
                    phoneNumber: true, companyNumber: true, companyJurisdiction: true, enquiry: true, ownerUserId: true,
                    disqualifiedReason: true, convertedAccountId: true, convertedPersonId: true, convertedAt: true,
                    createdAt: true, updatedAt: true,
                },
                orderBy: order,
                take: take + 1,
            });
            return page(rows, take, (r) => ({
                id: r.id, status: r.status, source: r.source, companyName: r.companyName, personName: r.personName,
                emailAddress: r.emailAddress, phoneNumber: r.phoneNumber, companyNumber: r.companyNumber,
                companyJurisdiction: r.companyJurisdiction, enquiry: r.enquiry, ownerUserId: r.ownerUserId,
                disqualifiedReason: r.disqualifiedReason, convertedAccountId: r.convertedAccountId,
                convertedPersonId: r.convertedPersonId, convertedAt: iso(r.convertedAt),
                createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt),
            }));
        }
        case 'deals': {
            const rows = await db.crmDeal.findMany({
                where: { tenantId, ...visibleDealWhere(seer), ...after(cursor) },
                select: {
                    id: true, accountId: true, title: true, amountMinor: true, currency: true, expectedCloseDate: true,
                    ownerUserId: true, lostReason: true, closedAt: true, stageEnteredAt: true, createdAt: true, updatedAt: true,
                    pipeline: { select: { id: true, name: true } },
                    stage: { select: { id: true, name: true, kind: true } },
                },
                orderBy: order,
                take: take + 1,
            });
            return page(rows, take, (r) => ({
                id: r.id, accountId: r.accountId, title: r.title,
                amount: formatMinorAsDecimal(r.amountMinor, r.currency), currency: r.currency,
                expectedCloseDate: iso(r.expectedCloseDate), ownerUserId: r.ownerUserId,
                pipelineId: r.pipeline.id, pipelineName: r.pipeline.name,
                stageId: r.stage.id, stageName: r.stage.name, stageKind: r.stage.kind,
                lostReason: r.lostReason, closedAt: iso(r.closedAt), stageEnteredAt: iso(r.stageEnteredAt),
                createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt),
            }));
        }
        case 'quote-revisions': {
            const visibleQuote: Prisma.CrmQuoteWhereInput = { deal: visibleDealWhere(seer) };
            const rows = await db.crmQuoteRevision.findMany({
                where: { tenantId, quote: visibleQuote, ...after(cursor) },
                select: {
                    id: true, revisionNumber: true, status: true, statusChangedAt: true, currency: true, validUntil: true,
                    lineCount: true, netMinor: true, taxMinor: true, grossMinor: true, contentHash: true, createdAt: true,
                    quote: { select: { id: true, quoteNumber: true, dealId: true } },
                },
                orderBy: order,
                take: take + 1,
            });
            return page(rows, take, (r) => ({
                id: r.id, quoteId: r.quote.id, quoteNumber: r.quote.quoteNumber, dealId: r.quote.dealId,
                revisionNumber: r.revisionNumber, status: r.status, statusChangedAt: iso(r.statusChangedAt),
                currency: r.currency, validUntil: iso(r.validUntil), lineCount: r.lineCount,
                net: formatMinorAsDecimal(r.netMinor, r.currency), tax: formatMinorAsDecimal(r.taxMinor, r.currency),
                gross: formatMinorAsDecimal(r.grossMinor, r.currency), contentHash: r.contentHash,
                createdAt: iso(r.createdAt),
            }));
        }
    }
}
