/**
 * Stock beside the ledger at a month's end (Inflect Business P26.2). Once a
 * warehouse is in the company's books, its value comes from the value entries
 * themselves: goods on the inventory accounts, and apart from them the goods
 * received and not billed. The quantities are held against the stock journal,
 * and what is not valued, not posted or not decided holds the month.
 *
 * Goods that moved in the month and are valued in the next open one are told
 * apart, by quantity and amount: they explain the quantities and move no
 * figure, because the ledger booked them on the same later day.
 *
 * A bill whose goods are still on their way holds nothing. One the next run
 * would settle does: until then the goods' cost stands on the bill's expense
 * account, and a run after the lock could only book it in the next month.
 *
 * A month that ended before the first warehouse came in keeps the balance a
 * person states. It is still held while a movement dated back into it has no
 * value, because the database would keep the month open.
 */
import type { PrismaTx } from '@/lib/db-context';
import type { CloseBlocker, CloseExplained, CloseSourceReading } from '@/lib/erp/close/contract';
import { blockersOf, closeFigure, closeReading } from '@/lib/erp/close/readings';
import { formatQuantity } from '@/lib/erp/quantity';
import { contentHashOf } from '@/lib/erp/vat/hash';
import { firstOpeningDay, stockAccountsInTx, stockPositionsInTx, stockWaitsInTx, type StockWaits } from '../../costing/month-stock';
import { COSTING_CURRENCY } from '../../costing/support';
import type { CloseScope } from '../scope';
import { readExternalSourceInTx } from './external';

const ZERO = BigInt(0);

function waitBlockers(w: StockWaits): CloseBlocker[] {
    const { held } = w;
    return [
        ...blockersOf('STOCK_COST_MISSING', held.STOCK_COST_MISSING.refs, held.STOCK_COST_MISSING.count),
        ...blockersOf('STOCK_POLICY_MISSING', held.STOCK_POLICY_MISSING.refs, held.STOCK_POLICY_MISSING.count),
        ...blockersOf('STOCK_VALUE_TOO_LARGE', held.STOCK_VALUE_TOO_LARGE.refs, held.STOCK_VALUE_TOO_LARGE.count),
        ...blockersOf('STOCK_BEHIND', held.STOCK_BEHIND.refs, held.STOCK_BEHIND.count),
        ...blockersOf('STOCK_NOT_READ', w.unread.refs, w.unread.count),
        ...blockersOf('STOCK_NOT_POSTED', w.unposted.refs, w.unposted.count),
        ...blockersOf('STOCK_JOURNAL_DRAFT', w.draftJournals.refs, w.draftJournals.count),
        ...blockersOf('STOCK_COST_UNDECIDED', w.undecided.refs, w.undecided.count),
        ...blockersOf('STOCK_BILL_NOT_SETTLED', w.billsDue.refs, w.billsDue.count),
    ];
}

export async function readInventoryInTx(db: PrismaTx, scope: CloseScope): Promise<CloseSourceReading> {
    const { tenantId, bookId, endDay } = scope;
    const opening = await firstOpeningDay(db, tenantId, bookId);
    if (opening === null || scope.currency !== COSTING_CURRENCY) return readExternalSourceInTx(db, scope, 'INVENTORY');
    const waits = await stockWaitsInTx(db, tenantId, bookId, endDay);
    const blockers = waitBlockers(waits);
    if (opening > endDay) {
        const stated = await readExternalSourceInTx(db, scope, 'INVENTORY');
        if (blockers.length === 0) return stated;
        return { ...stated, applies: true, agrees: false, blockers: [...stated.blockers, ...blockers], watermark: contentHashOf({ stated: stated.watermark, blockers }) };
    }
    const accounts = await stockAccountsInTx(db, tenantId, bookId, endDay);
    const positions = await stockPositionsInTx(db, tenantId, bookId, endDay);
    blockers.push(...blockersOf('STOCK_QUANTITY_DIFFERS', positions.differs.refs, positions.differs.count), ...blockersOf('STOCK_LAYERS_DIFFER', positions.layersDiffer.refs, positions.layersDiffer.count));

    const inLedger = scope.ledger.filter((l) => l.currency === COSTING_CURRENCY);
    const ledger = new Map(inLedger.map((l) => [l.accountCode, l.debitMinor - l.creditMinor]));
    const kept = new Map(accounts.map((a) => [a.accountCode, a]));
    const inventory = [...new Set([...accounts.filter((a) => a.accountKind === 'INVENTORY').map((a) => a.accountCode), ...inLedger.filter((l) => l.controlKind === 'INVENTORY').map((l) => l.accountCode)])].sort();
    const figure = (code: string, accountCode: string) => closeFigure(code, COSTING_CURRENCY, ledger.get(accountCode) ?? ZERO, kept.get(accountCode)?.valueMinor ?? ZERO, accountCode);
    const figures = [
        ...inventory.map((c) => figure('ACCOUNT_BALANCE', c)),
        ...accounts.filter((a) => a.accountKind === 'RECEIVED').map((a) => figure('GOODS_NOT_BILLED', a.accountCode)),
    ].filter((f) => f.ledgerMinor !== '0' || f.sourceMinor !== '0' || (kept.get(f.accountCode ?? '')?.entries ?? 0) > 0);
    const explained: CloseExplained[] = positions.late.rows.map((r) => ({
        code: 'STOCK_VALUED_LATER', ref: r.ref, quantity: formatQuantity(r.late), amountMinor: r.lateMinor.toString(), count: positions.late.count,
    }));
    const reading = closeReading('INVENTORY', figures.length > 0 || blockers.length > 0 || positions.count > 0, figures, blockers, {
        accounts: accounts.map((a) => [a.accountCode, a.accountKind, a.valueMinor.toString(), a.onTheWayMinor.toString(), a.entries]),
        ledger: figures.map((f) => { const l = inLedger.find((x) => x.accountCode === f.accountCode); return [f.accountCode, l?.debitMinor.toString() ?? '0', l?.creditMinor.toString() ?? '0']; }),
        positions: positions.digest, late: [positions.late.count, positions.late.amountMinor.toString()], held: waits.heldByCode,
        waits: [waits.unread, waits.unposted, waits.draftJournals, waits.undecided, waits.billsDue],
    });
    return explained.length > 0 ? { ...reading, explained } : reading;
}
