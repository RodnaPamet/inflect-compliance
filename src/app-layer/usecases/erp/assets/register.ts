/**
 * Loading a book's approved assets as facts (Inflect Business P18.1): what
 * was capitalised, its schedules, who carries it, and what posted batches and
 * approved impairments wrote off through a month. One load answers the
 * monthly batch, a change, the roll-forward and the month's close.
 *
 * Every read is bounded. A register past the caps is said to be `truncated`,
 * and the caller refuses or reports it, never a figure over part of it.
 *
 * @module usecases/erp/assets/register
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError } from '@/lib/errors/types';
import { dateAsDay, dayAsDate, periodBounds } from '@/lib/erp/books';
import type { AssetSchedule, AssetShare, SchedulePurpose } from '@/lib/erp/assets/depreciation';
import type { AssetAccounts, AssetFacts } from '@/lib/erp/assets/register';
import type { EventContent } from '@/lib/erp/assets/events';

/** The most assets one book's batch, roll-forward or close reads. */
export const REGISTER_ASSETS_MAX = 2000;
export const REGISTER_COMPONENTS_MAX = 10_000;

const factsSelect = {
    id: true, assetNumber: true, version: true, accountsJson: true, costMinor: true, inServiceOn: true, disposedOn: true, sourceKind: true,
    sourceBillId: true, sourceJournalId: true, capitalizationJournalId: true,
    components: { select: { id: true, componentNo: true, label: true, costMinor: true }, orderBy: { componentNo: 'asc' } },
    schedules: {
        select: {
            componentId: true, schedulePurpose: true, revision: true, depreciableMinor: true, residualMinor: true, lifeMonths: true, annualRateBp: true, rateThroughPeriod: true, laterRateBp: true,
            priorDepreciatedMinor: true, firstPeriod: true,
        },
        orderBy: { revision: 'asc' },
    },
    allocations: { select: { revision: true, fromPeriod: true, sharesJson: true }, orderBy: { revision: 'asc' } },
} satisfies Prisma.FixedAssetSelect;

export interface RegisterScope {
    /** The last month whose charges and impairments count. */
    throughPeriod: string;
    /** Leave out what left the register before this day. */
    disposedSince?: string;
    assetIds?: readonly string[];
    /** Also what is not approved yet or never was, so a draft's figures can be shown before anybody approves it. */
    anyStatus?: boolean;
}

/** The day an asset's cost came onto the ledger. */
async function recognitionDays(db: PrismaTx, tenantId: string, rows: ReadonlyArray<{ id: string; sourceKind: string; sourceBillId: string | null; sourceJournalId: string | null; capitalizationJournalId: string | null }>): Promise<Map<string, string>> {
    const billIds = [...new Set(rows.filter((r) => !r.capitalizationJournalId && r.sourceBillId).map((r) => r.sourceBillId as string))];
    const bills = billIds.length === 0 ? [] : await db.erpSupplierBill.findMany({ where: { tenantId, id: { in: billIds } }, select: { id: true, journalId: true }, take: billIds.length });
    const journalOfBill = new Map(bills.map((b) => [b.id, b.journalId]));
    const journalOf = (r: (typeof rows)[number]) => r.capitalizationJournalId ?? (r.sourceBillId ? journalOfBill.get(r.sourceBillId) ?? null : r.sourceKind === 'JOURNAL' ? r.sourceJournalId : null);
    const journalIds = [...new Set(rows.map(journalOf).filter((id): id is string => !!id))];
    const journals = journalIds.length === 0 ? [] : await db.erpJournal.findMany({ where: { tenantId, id: { in: journalIds } }, select: { id: true, entryDate: true }, take: journalIds.length });
    const dayOf = new Map(journals.map((j) => [j.id, dateAsDay(j.entryDate)]));
    const out = new Map<string, string>();
    for (const r of rows) {
        const journalId = journalOf(r);
        const day = journalId ? dayOf.get(journalId) : undefined;
        if (day) out.set(r.id, day);
    }
    return out;
}

/** The book's approved assets with their charges through a month. */
export async function loadRegisterInTx(db: PrismaTx, tenantId: string, bookId: string, scope: RegisterScope): Promise<{ assets: AssetFacts[]; truncated: boolean }> {
    const rows = await db.fixedAsset.findMany({
        where: {
            tenantId, bookId, ...(scope.anyStatus ? {} : { assetStatus: { in: ['ACTIVE', 'DISPOSED'] } }),
            ...(scope.disposedSince ? { OR: [{ disposedOn: null }, { disposedOn: { gte: dayAsDate(scope.disposedSince) } }] } : {}),
            ...(scope.assetIds ? { id: { in: [...scope.assetIds] } } : {}),
        },
        select: factsSelect, orderBy: { assetNumber: 'asc' }, take: REGISTER_ASSETS_MAX + 1,
    });
    if (rows.length > REGISTER_ASSETS_MAX || rows.reduce((n, r) => n + r.components.length, 0) > REGISTER_COMPONENTS_MAX) return { assets: [], truncated: true };
    if (rows.length === 0) return { assets: [], truncated: false };

    const only = scope.assetIds ? { assetId: { in: [...scope.assetIds] } } : {};
    const posted = { tenantId, ...only, run: { bookId, runStatus: 'POSTED' } } satisfies Prisma.ErpDepreciationLineWhereInput;
    const [through, newest, impairments, recognised] = [
        await db.erpDepreciationLine.groupBy({ by: ['componentId', 'schedulePurpose'], where: { ...posted, periodCode: { lte: scope.throughPeriod } }, _sum: { amountMinor: true } }),
        await db.erpDepreciationLine.groupBy({ by: ['componentId'], where: posted, _max: { periodCode: true } }),
        await db.fixedAssetEvent.findMany({
            where: { tenantId, bookId, ...only, eventKind: 'IMPAIRMENT', eventStatus: 'APPROVED', effectiveOn: { lte: dayAsDate(periodBounds(scope.throughPeriod).endsOn) } },
            select: { contentJson: true }, take: REGISTER_COMPONENTS_MAX + 1,
        }),
        await recognitionDays(db, tenantId, rows),
    ];
    if (impairments.length > REGISTER_COMPONENTS_MAX) return { assets: [], truncated: true };

    const charged = new Map(through.map((t) => [`${t.componentId}|${t.schedulePurpose}`, t._sum.amountMinor ?? 0]));
    const lastOf = new Map(newest.map((n) => [n.componentId, n._max.periodCode]));
    const impaired = new Map<string, number>();
    for (const e of impairments) {
        for (const c of (e.contentJson as unknown as EventContent).components) impaired.set(c.componentId, (impaired.get(c.componentId) ?? 0) + c.impairedMinor);
    }

    const assets = rows.map((r): AssetFacts => {
        const schedulesOf = (componentId: string) => r.schedules.filter((s) => s.componentId === componentId).map((s): AssetSchedule => ({
            purpose: s.schedulePurpose as SchedulePurpose, revision: s.revision, depreciableMinor: s.depreciableMinor, residualMinor: s.residualMinor,
            lifeMonths: s.lifeMonths, annualRateBp: s.annualRateBp, rateThroughPeriod: s.rateThroughPeriod, laterRateBp: s.laterRateBp, priorMinor: s.priorDepreciatedMinor, firstPeriod: s.firstPeriod,
        }));
        // An opening record is the register's from the first day of the month it takes the asset over.
        const openedIn = r.schedules.find((s) => s.schedulePurpose === 'BOOK' && s.revision === 1)?.firstPeriod;
        const recognisedOn = recognised.get(r.id) ?? (openedIn ? `${openedIn}-01` : dateAsDay(r.inServiceOn));
        return {
            id: r.id, assetNumber: r.assetNumber, version: r.version, accounts: r.accountsJson as unknown as AssetAccounts, costMinor: r.costMinor,
            inServiceOn: dateAsDay(r.inServiceOn), recognisedOn, disposedOn: r.disposedOn ? dateAsDay(r.disposedOn) : null,
            components: r.components.map((c) => ({
                id: c.id, componentNo: c.componentNo, label: c.label, costMinor: c.costMinor, schedules: schedulesOf(c.id),
                charged: { BOOK: charged.get(`${c.id}|BOOK`) ?? 0, TAX: charged.get(`${c.id}|TAX`) ?? 0 },
                impairedMinor: impaired.get(c.id) ?? 0, lastChargedPeriod: lastOf.get(c.id) ?? null,
            })),
            allocations: r.allocations.map((a) => ({ revision: a.revision, fromPeriod: a.fromPeriod, shares: a.sharesJson as unknown as AssetShare[] })),
        };
    });
    return { assets, truncated: false };
}

/** The same, for a caller that has no use for part of a register. */
export async function requireRegisterInTx(db: PrismaTx, tenantId: string, bookId: string, scope: RegisterScope): Promise<AssetFacts[]> {
    const { assets, truncated } = await loadRegisterInTx(db, tenantId, bookId, scope);
    if (truncated) throw new ConflictError('This register is larger than one batch reads.', { reason: 'ERP_ASSET_REGISTER_TOO_LARGE' });
    return assets;
}
