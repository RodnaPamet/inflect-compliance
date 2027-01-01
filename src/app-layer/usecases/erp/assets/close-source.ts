/**
 * The fixed-asset register beside the ledger, for a month's close (Inflect
 * Business P18.1). CLOSE reads this through one function and signs against
 * its watermark.
 *
 * Every account that holds the cost or the accumulated depreciation of an
 * asset, or that a class names for it, is compared with the register at the
 * month's end. A posting nobody made through the register shows as a
 * difference; what has not been decided or charged yet is a blocker.
 *
 * @module usecases/erp/assets/close-source
 */
import type { PrismaTx } from '@/lib/db-context';
import { dayAsDate, periodBounds } from '@/lib/erp/books';
import type { CloseBlocker, CloseFigure, CloseSourceReading } from '@/lib/erp/close/contract';
import { assetWrittenOff, dueLines, heldOn, registerBalances } from '@/lib/erp/assets/register';
import { contentHashOf } from '@/lib/erp/vat/hash';
import { ASSET_CURRENCY } from './support';
import { ASSET_CLASSES_MAX } from './classes';
import { loadRegisterInTx } from './register';

/** Undecided records are named up to this many each; the count is always whole. */
const NAMED_MAX = 20;

/** What the register owes the ledger's named accounts at the end of a day, debit positive. */
async function ledgerBalances(db: PrismaTx, tenantId: string, bookId: string, codes: readonly string[], endsOn: string): Promise<Map<string, bigint>> {
    if (codes.length === 0) return new Map();
    const accounts = await db.erpAccount.findMany({ where: { tenantId, bookId, code: { in: [...codes] } }, select: { id: true, code: true }, take: codes.length });
    const sums = await db.erpJournalLine.groupBy({
        by: ['accountId'],
        where: { tenantId, bookId, accountId: { in: accounts.map((a) => a.id) }, journal: { bookId, status: 'POSTED', currency: ASSET_CURRENCY, entryDate: { lte: dayAsDate(endsOn) } } },
        _sum: { debitMinor: true, creditMinor: true },
    });
    const codeOf = new Map(accounts.map((a) => [a.id, a.code]));
    return new Map(sums.map((s) => [codeOf.get(s.accountId) as string, BigInt(s._sum.debitMinor ?? 0) - BigInt(s._sum.creditMinor ?? 0)]));
}

/** What the fixed-asset register says about a month, beside its ledger accounts. */
export async function readFixedAssetsCloseSourceInTx(db: PrismaTx, tenantId: string, bookId: string, periodCode: string): Promise<CloseSourceReading> {
    const { startsOn, endsOn } = periodBounds(periodCode);
    const monthEnd = dayAsDate(endsOn);
    const { assets, truncated } = await loadRegisterInTx(db, tenantId, bookId, { throughPeriod: periodCode, disposedSince: startsOn });
    const classes = await db.erpAssetClass.findMany({
        where: { tenantId, bookId }, select: { costAccount: true, accumulatedAccount: true }, orderBy: { code: 'asc' }, take: ASSET_CLASSES_MAX,
    });

    const roles = new Map<string, 'COST' | 'ACCUMULATED'>();
    for (const a of [...classes, ...assets.map((x) => x.accounts)]) {
        roles.set(a.costAccount, 'COST');
        roles.set(a.accumulatedAccount, 'ACCUMULATED');
    }
    const codes = [...roles.keys()].sort();
    const ledger = await ledgerBalances(db, tenantId, bookId, codes, endsOn);
    const register = registerBalances(assets, endsOn);
    const figures: CloseFigure[] = codes.flatMap((code) => {
        const ledgerMinor = ledger.get(code) ?? BigInt(0);
        const sourceMinor = BigInt(register.get(code) ?? 0);
        if (!ledger.has(code) && !register.has(code)) return [];
        return [{
            figure: roles.get(code) === 'COST' ? 'ASSET_COST' : 'ASSET_ACCUMULATED', accountCode: code, currency: ASSET_CURRENCY,
            ledgerMinor: ledgerMinor.toString(), sourceMinor: sourceMinor.toString(), differenceMinor: (ledgerMinor - sourceMinor).toString(),
        }];
    });

    // By the day it was acquired: its capitalisation belongs to that month, whenever it starts working.
    const waitingWhere = { tenantId, bookId, assetStatus: 'PENDING_APPROVAL', acquiredOn: { lte: monthEnd } };
    const runsWhere = { tenantId, bookId, runStatus: 'PREPARED', periodCode: { lte: periodCode } };
    const eventsWhere = { tenantId, bookId, eventStatus: 'PROPOSED', effectiveOn: { lte: monthEnd } };
    const waiting = await db.fixedAsset.findMany({ where: waitingWhere, select: { assetNumber: true }, orderBy: { assetNumber: 'asc' }, take: NAMED_MAX });
    const waitingCount = await db.fixedAsset.count({ where: waitingWhere });
    const prepared = await db.erpDepreciationRun.findMany({ where: runsWhere, select: { periodCode: true, runNo: true }, orderBy: [{ periodCode: 'asc' }, { runNo: 'asc' }], take: NAMED_MAX });
    const undecided = await db.fixedAssetEvent.findMany({ where: eventsWhere, select: { eventNo: true, asset: { select: { assetNumber: true } } }, orderBy: [{ assetId: 'asc' }, { eventNo: 'asc' }], take: NAMED_MAX });
    const undecidedCount = await db.fixedAssetEvent.count({ where: eventsWhere });
    const due = dueLines(assets, periodCode);

    const blockers: CloseBlocker[] = [];
    if (truncated) blockers.push({ code: 'REGISTER_TOO_LARGE' });
    if (waitingCount > 0) blockers.push({ code: 'ASSETS_AWAITING_APPROVAL', ref: waiting.map((a) => `A-${a.assetNumber}`).join(', '), count: waitingCount });
    for (const r of prepared) blockers.push({ code: 'DEPRECIATION_AWAITING_APPROVAL', ref: `${r.periodCode}/${r.runNo}`, count: 1 });
    if (due.length > 0) blockers.push({ code: 'DEPRECIATION_NOT_POSTED', ref: periodCode, count: new Set(due.map((l) => l.assetId)).size });
    if (undecidedCount > 0) {
        blockers.push({ code: 'ASSET_CHANGES_UNDECIDED', ref: [...new Set(undecided.map((e) => `A-${e.asset.assetNumber}/${e.eventNo}`))].join(', '), count: undecidedCount });
    }

    // Only what the month itself says: a later month's batch or change never moves an earlier month's watermark.
    const digest = assets.filter((a) => a.recognisedOn <= endsOn).map((a) => ({ id: a.id, held: heldOn(a, endsOn), costMinor: a.costMinor, writtenOffMinor: assetWrittenOff(a, 'BOOK'), taxMinor: assetWrittenOff(a, 'TAX') }));

    const applies = assets.length > 0 || truncated || blockers.length > 0 || figures.length > 0;
    return {
        code: 'FIXED_ASSETS', applies,
        agrees: applies && blockers.length === 0 && figures.every((f) => f.differenceMinor === '0'),
        watermark: contentHashOf({ periodCode, figures, blockers, assets: digest }),
        figures, blockers,
    };
}
