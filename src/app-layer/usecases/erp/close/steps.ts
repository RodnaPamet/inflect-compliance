/**
 * The steps of a close that compare nothing with an outside source (Inflect
 * Business P18.2): the adjustments a person confirms, the remeasurement of
 * foreign balances, and the year-end transfer. Each answers like a source, so
 * the checklist signs it, finds it stale and holds the lock in one way.
 */
import type { PrismaTx } from '@/lib/db-context';
import { blockersOf, closeReading, type CloseItemReading } from '@/lib/erp/close/readings';
import type { CloseBlocker, ErpCloseStepCode } from '@/lib/erp/close/contract';
import { contentHashOf } from '@/lib/erp/vat/hash';
import { postedRemeasurementsInTx, readForeignBalancesInTx } from './foreign-balances';
import { isResultAccount, type CloseScope } from './scope';

const ADJUSTMENTS_MAX = 500;

async function adjustmentsOf(db: PrismaTx, scope: CloseScope) {
    return db.erpCloseAdjustment.findMany({
        where: { tenantId: scope.tenantId, bookId: scope.bookId, periodCode: scope.periodCode, adjustmentStatus: { in: ['PROPOSED', 'POSTED'] } },
        orderBy: { adjustmentNo: 'asc' }, take: ADJUSTMENTS_MAX,
        select: { adjustmentNo: true, adjustmentKind: true, adjustmentStatus: true, contentHash: true },
    });
}

export async function readCloseStepInTx(db: PrismaTx, scope: CloseScope, code: ErpCloseStepCode): Promise<CloseItemReading> {
    const all = await adjustmentsOf(db, scope);
    const kinds = (match: (kind: string) => boolean) => all.filter((a) => match(a.adjustmentKind));
    const waiting = (rows: typeof all) => blockersOf('ADJUSTMENT_NOT_DECIDED', rows.filter((a) => a.adjustmentStatus === 'PROPOSED').map((a) => String(a.adjustmentNo)));
    const facts = (rows: typeof all) => rows.map((a) => [a.adjustmentNo, a.adjustmentKind, a.adjustmentStatus, a.contentHash]);

    if (code === 'ACCRUALS') {
        const rows = kinds((k) => k !== 'FX_REMEASUREMENT' && k !== 'CLOSING_TRANSFER');
        return closeReading('ACCRUALS', true, [], waiting(rows), facts(rows));
    }
    if (code === 'FX_REMEASUREMENT') {
        const rows = kinds((k) => k === 'FX_REMEASUREMENT');
        const balances = await readForeignBalancesInTx(db, scope);
        const posted = await postedRemeasurementsInTx(db, scope);
        const covered = balances.length === 0 ? rows.length === 0 || posted[0]?.balancesHash === contentHashOf([]) : posted[0]?.balancesHash === contentHashOf(balances);
        const blockers: CloseBlocker[] = [...waiting(rows)];
        if (!covered) blockers.push(...(balances.length > 0 ? blockersOf('NOT_REMEASURED', balances.map((b) => `${b.balanceKind} ${b.currency}`)) : [{ code: 'NOT_REMEASURED' }]));
        return closeReading('FX_REMEASUREMENT', balances.length > 0 || rows.length > 0, [], blockers, { balances, adjustments: facts(rows) });
    }
    const rows = kinds((k) => k === 'CLOSING_TRANSFER');
    const inCurrency = scope.ledger.filter((l) => l.currency === scope.currency && l.debitMinor !== l.creditMinor);
    const left = inCurrency.filter((l) => isResultAccount(l.statementLine));
    const unplaced = inCurrency.filter((l) => l.statementLine === null);
    const blockers = [
        ...waiting(rows),
        ...blockersOf('RESULT_NOT_TRANSFERRED', left.map((l) => l.accountCode)),
        // An account without a statement line could be income or expense, and nothing would say so.
        ...blockersOf('ACCOUNT_LINE_MISSING', unplaced.map((l) => l.accountCode)),
    ];
    return closeReading('CLOSING_TRANSFER', left.length > 0 || unplaced.length > 0 || rows.length > 0, [], blockers, {
        adjustments: facts(rows), left: left.map((l) => [l.accountCode, l.debitMinor.toString(), l.creditMinor.toString()]),
    });
}
