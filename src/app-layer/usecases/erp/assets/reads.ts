/**
 * Reading the fixed-asset register (Inflect Business P18.1): the list, one
 * asset with what was charged and what is still to come, how the register
 * moved over a window of months, and the register at a month's end as CSV.
 *
 * Every figure comes from the loader and the pure rules the monthly batch and
 * the close read, so no two screens disagree. A register past its caps is
 * refused, never shown in part.
 *
 * @module usecases/erp/assets/reads
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest } from '@/lib/errors/types';
import { toCsv } from '@/lib/csv/format-csv';
import { dateAsDay, periodBounds } from '@/lib/erp/books';
import { minorAsText } from '@/lib/erp/ledger';
import { addPeriods, ERP_SCHEDULE_PURPOSES, forecastAfter, type SchedulePurpose } from '@/lib/erp/assets/depreciation';
import { assetWrittenOff, componentWrittenOff, heldOn, rollForward, type AssetFacts, type ComponentFacts } from '@/lib/erp/assets/register';
import { taxAssetFromMinor } from '@/lib/erp/assets/tax-ruleset';
import { assertErp, erpPageSize, isErpRecordId } from '../policy';
import { cleanPeriodCode, oneOf, readTaxBook } from '../tax-support';
import { assetSelect, assetView, readAssetInTx } from './assets';
import { assetEventSelect, assetEventView } from './events';
import { loadRegisterInTx, REGISTER_ASSETS_MAX, requireRegisterInTx } from './register';
import { ASSET_CURRENCY, audit, refuseBeforeEuro } from './support';
import { escapeLike } from '@/lib/db/like-text';

export const ASSET_STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'ACTIVE', 'DISPOSED', 'REJECTED', 'WITHDRAWN'] as const;
/** Every charge there is, whatever month it is of. */
const ALL_PERIODS = '9999-12';
/** The most months of one schedule's forecast; a longer life says that it goes on. */
export const ASSET_FORECAST_MONTHS_MAX = 120;
const EVENTS_SHOWN_MAX = 100;

const SEARCH_MAX = 100;

export async function listErpAssets(
    ctx: RequestContext, bookId: string, query: { assetStatus?: string; classId?: string; search?: string; itAssetId?: string; cursor?: string; limit?: number } = {},
) {
    await assertErp(ctx, 'view', 'ErpBook', bookId);
    const take = erpPageSize(query.limit);
    const search = query.search?.trim().slice(0, SEARCH_MAX);
    const where: Prisma.FixedAssetWhereInput = {
        tenantId: ctx.tenantId, bookId, ...(query.assetStatus ? { assetStatus: oneOf(query.assetStatus, ASSET_STATUSES, 'assetStatus') } : {}),
        ...(query.classId ? { classId: query.classId } : {}), ...(query.itAssetId ? { itAssetId: query.itAssetId } : {}),
        ...(search ? { label: { contains: escapeLike(search), mode: 'insensitive' } } : {}),
    };
    return runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        const rows = await db.fixedAsset.findMany({
            where, select: assetSelect, orderBy: { assetNumber: 'desc' }, take: take + 1,
            ...(query.cursor && isErpRecordId(query.cursor) ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = rows.slice(0, take);
        const { assets } = page.length === 0 ? { assets: [] } : await loadRegisterInTx(db, ctx.tenantId, bookId, { throughPeriod: ALL_PERIODS, assetIds: page.map((a) => a.id), anyStatus: true });
        const factsOf = new Map(assets.map((a) => [a.id, a]));
        return {
            assets: page.map((a) => {
                const writtenOff = factsOf.has(a.id) ? assetWrittenOff(factsOf.get(a.id) as AssetFacts, 'BOOK') : 0;
                return { ...assetView(a), writtenOffMinor: String(writtenOff), carryingMinor: String(a.assetStatus === 'DISPOSED' ? 0 : a.costMinor - writtenOff) };
            }),
            nextCursor: rows.length > take ? page[page.length - 1].id : null,
        };
    });
}

/** The month before the first one a batch can still be posted in. */
async function monthBeforeOpen(db: PrismaTx, tenantId: string, bookId: string): Promise<string | null> {
    const own = { tenantId, bookId, periodCode: { gte: '2026-01' } };
    const open = await db.erpFiscalPeriod.findFirst({ where: { ...own, status: 'OPEN' }, select: { periodCode: true }, orderBy: { periodCode: 'asc' } });
    if (open) return addPeriods(open.periodCode, -1);
    const newest = await db.erpFiscalPeriod.findFirst({ where: own, select: { periodCode: true }, orderBy: { periodCode: 'desc' } });
    return newest?.periodCode ?? null;
}

function scheduleView(c: ComponentFacts, purpose: SchedulePurpose, afterPeriod: string | null, status: string) {
    const writtenOff = componentWrittenOff(c, purpose);
    const ended = !['DRAFT', 'PENDING_APPROVAL', 'ACTIVE'].includes(status);
    const after = [afterPeriod, c.lastChargedPeriod].filter((p): p is string => p !== null).sort().at(-1) ?? '2025-12';
    const forecast = ended ? { months: [], truncated: false } : forecastAfter(c.schedules, purpose, c.costMinor, after, writtenOff, ASSET_FORECAST_MONTHS_MAX);
    return {
        purpose, writtenOffMinor: String(writtenOff),
        // A disposed asset is carried at nothing, as the register says; its disposal keeps what it left at.
        carryingMinor: String(status === 'DISPOSED' ? 0 : c.costMinor - writtenOff), chargedMinor: String(c.charged[purpose]),
        revisions: c.schedules.filter((s) => s.purpose === purpose).map((s) => ({
            revision: s.revision, firstPeriod: s.firstPeriod, priorMinor: String(s.priorMinor), depreciableMinor: String(s.depreciableMinor), residualMinor: String(s.residualMinor),
            lifeMonths: s.lifeMonths, annualRateBp: s.annualRateBp, rateThroughPeriod: s.rateThroughPeriod ?? null, laterRateBp: s.laterRateBp ?? null,
        })),
        forecast: forecast.months.map((m) => ({ periodCode: m.periodCode, amountMinor: String(m.amountMinor), cumulativeMinor: String(m.cumulativeMinor) })),
        forecastTruncated: forecast.truncated,
    };
}

/** One asset with both schedules, who carries it, and its newest changes. */
export async function getErpAsset(ctx: RequestContext, bookId: string, assetId: string) {
    await assertErp(ctx, 'view', 'FixedAsset', assetId);
    return runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        const asset = await readAssetInTx(db, ctx, bookId, assetId);
        const facts = (await requireRegisterInTx(db, ctx.tenantId, bookId, { throughPeriod: ALL_PERIODS, assetIds: [asset.id], anyStatus: true }))[0];
        const afterPeriod = await monthBeforeOpen(db, ctx.tenantId, bookId);
        const acquiredOn = dateAsDay(asset.acquiredOn);
        const tax = await db.fixedAssetSchedule.findFirst({ where: { tenantId: ctx.tenantId, assetId: asset.id, schedulePurpose: 'TAX' }, select: { taxRegime: true }, orderBy: { revision: 'desc' } });
        const events = await db.fixedAssetEvent.findMany({ where: { tenantId: ctx.tenantId, assetId: asset.id }, select: assetEventSelect, orderBy: { eventNo: 'desc' }, take: EVENTS_SHOWN_MAX + 1 });
        return {
            ...assetView(asset), recognisedOn: facts.recognisedOn, taxRegime: tax?.taxRegime ?? 'ORDINARY', taxAssetFromMinor: String(taxAssetFromMinor(acquiredOn)),
            belowTaxAssetFrom: asset.costMinor < taxAssetFromMinor(acquiredOn),
            components: facts.components.map((c) => ({
                id: c.id, componentNo: c.componentNo, label: c.label, costMinor: String(c.costMinor), impairedMinor: String(c.impairedMinor), lastChargedPeriod: c.lastChargedPeriod,
                schedules: ERP_SCHEDULE_PURPOSES.map((purpose) => scheduleView(c, purpose, afterPeriod, asset.assetStatus)),
            })),
            allocations: facts.allocations,
            events: events.slice(0, EVENTS_SHOWN_MAX).map(assetEventView), eventsTruncated: events.length > EVENTS_SHOWN_MAX,
        };
    });
}

/** What posted batches charged one asset, the newest month first. */
export async function listErpAssetCharges(ctx: RequestContext, bookId: string, assetId: string, query: { cursor?: string; limit?: number } = {}) {
    await assertErp(ctx, 'view', 'FixedAsset', assetId);
    const take = erpPageSize(query.limit);
    return runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        const asset = await readAssetInTx(db, ctx, bookId, assetId);
        const rows = await db.erpDepreciationLine.findMany({
            where: { tenantId: ctx.tenantId, assetId: asset.id, run: { runStatus: 'POSTED' } },
            select: {
                id: true, componentId: true, schedulePurpose: true, periodCode: true, amountMinor: true, cumulativeMinor: true,
                component: { select: { componentNo: true } }, run: { select: { id: true, runNo: true, journalId: true } },
            },
            orderBy: [{ periodCode: 'desc' }, { schedulePurpose: 'asc' }, { component: { componentNo: 'asc' } }, { id: 'asc' }], take: take + 1,
            ...(query.cursor && isErpRecordId(query.cursor) ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = rows.slice(0, take);
        return {
            charges: page.map((l) => ({
                id: l.id, periodCode: l.periodCode, purpose: l.schedulePurpose, componentId: l.componentId, componentNo: l.component.componentNo, amountMinor: String(l.amountMinor),
                cumulativeMinor: String(l.cumulativeMinor), runId: l.run.id, runNo: l.run.runNo, journalId: l.schedulePurpose === 'BOOK' ? l.run.journalId : null,
            })),
            nextCursor: rows.length > take ? page[page.length - 1].id : null,
        };
    });
}

/** How the register moved from one month's start to another's end. */
export async function getErpAssetRollForward(ctx: RequestContext, bookId: string, query: { fromPeriod: string; toPeriod?: string }) {
    await assertErp(ctx, 'view', 'ErpBook', bookId);
    const fromPeriod = cleanPeriodCode(query.fromPeriod, 'fromPeriod');
    const toPeriod = query.toPeriod === undefined ? fromPeriod : cleanPeriodCode(query.toPeriod, 'toPeriod');
    refuseBeforeEuro(`${fromPeriod}-01`, 'fromPeriod');
    if (toPeriod < fromPeriod) throw badRequest('The last month is on or after the first.', { reason: 'ERP_FIELD_INVALID', field: 'toPeriod' });
    const { startsOn } = periodBounds(fromPeriod);
    const { endsOn } = periodBounds(toPeriod);
    return runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        const before = await requireRegisterInTx(db, ctx.tenantId, bookId, { throughPeriod: addPeriods(fromPeriod, -1), disposedSince: startsOn });
        const after = await requireRegisterInTx(db, ctx.tenantId, bookId, { throughPeriod: toPeriod, disposedSince: startsOn });
        const rows = rollForward(before, after, startsOn, endsOn);
        return {
            fromPeriod, toPeriod, currency: ASSET_CURRENCY, agrees: rows.every((r) => r.agrees),
            rows: rows.map((r) => ({
                costAccount: r.costAccount, accumulatedAccount: r.accumulatedAccount, openingCostMinor: String(r.openingCostMinor), additionsMinor: String(r.additionsMinor),
                disposalsMinor: String(r.disposalsMinor), closingCostMinor: String(r.closingCostMinor), openingAccumulatedMinor: String(r.openingAccumulatedMinor),
                broughtInMinor: String(r.broughtInMinor), chargedMinor: String(r.chargedMinor), impairedMinor: String(r.impairedMinor), releasedMinor: String(r.releasedMinor),
                closingAccumulatedMinor: String(r.closingAccumulatedMinor), agrees: r.agrees,
            })),
        };
    });
}

const CSV_HEADER = [
    'Asset', 'Component', 'Name', 'Component name', 'Class', 'Source', 'Reference', 'In service', 'In the register since', 'Cost account', 'Accumulated account', 'Currency', 'Cost',
    'Written off', 'Carrying amount', 'Tax written off', 'Tax value',
] as const;

/** The register at a month's end as CSV, one row per component. */
export async function exportErpAssetRegister(ctx: RequestContext, bookId: string, query: { periodCode: string }): Promise<{ csv: string; filename: string; rows: number }> {
    await assertErp(ctx, 'view', 'ErpBook', bookId);
    const periodCode = cleanPeriodCode(query.periodCode);
    refuseBeforeEuro(`${periodCode}-01`, 'periodCode');
    const { startsOn, endsOn } = periodBounds(periodCode);
    return runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        const held = (await requireRegisterInTx(db, ctx.tenantId, bookId, { throughPeriod: periodCode, disposedSince: startsOn })).filter((a) => heldOn(a, endsOn));
        const named = await db.fixedAsset.findMany({
            where: { tenantId: ctx.tenantId, bookId, id: { in: held.map((a) => a.id) } }, select: { id: true, label: true, sourceKind: true, sourceReference: true, assetClass: { select: { code: true } } },
            take: REGISTER_ASSETS_MAX,
        });
        const nameOf = new Map(named.map((n) => [n.id, n]));
        const rows = held.flatMap((a) => {
            const n = nameOf.get(a.id);
            return a.components.map((c) => {
                const book = componentWrittenOff(c, 'BOOK');
                const tax = componentWrittenOff(c, 'TAX');
                return [
                    `A-${a.assetNumber}`, String(c.componentNo), n?.label, c.label, n?.assetClass.code, n?.sourceKind, n?.sourceReference, a.inServiceOn, a.recognisedOn, a.accounts.costAccount,
                    a.accounts.accumulatedAccount, ASSET_CURRENCY, minorAsText(c.costMinor), minorAsText(book), minorAsText(c.costMinor - book), minorAsText(tax), minorAsText(c.costMinor - tax),
                ];
            });
        });
        await logEvent(db, ctx, { action: 'ERP_ASSET_REGISTER_EXPORTED', entityType: 'ErpBook', entityId: bookId, detailsJson: audit('erp_asset_register_exported', { periodCode, rows: rows.length }) });
        return { csv: toCsv([CSV_HEADER, ...rows]), filename: `fixed-assets-${periodCode}.csv`, rows: rows.length };
    });
}
