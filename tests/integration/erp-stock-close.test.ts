/**
 * Stock at the month close (Inflect Business P26.2): a month of receipts,
 * sales, a return, a bill and freight closes with every figure equal to the
 * ledger, nothing that waits lets it close, and what is valued a month later
 * is explained. One company, one story, over the real database, whose own
 * guard is asked as well. The clock stands in a month that is not December,
 * so a year's end asks nothing of it.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { closeCommand, closeLine, closeTables, closeWorld, type CloseCompany } from '../helpers/erp-close';
import { COST_ACCOUNTS, costingWorld, type CostingWorld } from '../helpers/erp-costing-fixture';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { stockCommand, type StockItemRecord, type StockWarehouse } from '../helpers/erp-stock-fixture';
import { runInTenantContext } from '@/lib/db-context';
import type { CloseSourceReading } from '@/lib/erp/close/contract';
import { decideErpBillMatch } from '@/app-layer/usecases/erp/bill-matches';
import { closeErpFiscalPeriod, openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { importErpCloseBalances } from '@/app-layer/usecases/erp/close/imports';
import { freezeErpCloseRun, lockErpCloseRun } from '@/app-layer/usecases/erp/close/lock';
import { decideErpPeriodReopening, requestErpPeriodReopening } from '@/app-layer/usecases/erp/close/reopenings';
import { getErpCloseRun, refreshErpCloseRun, signErpCloseItem, startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';
import { readCloseScopeInTx } from '@/app-layer/usecases/erp/close/scope';
import { readCloseSourceInTx } from '@/app-layer/usecases/erp/close/sources';
import { approveErpCostAdjustment } from '@/app-layer/usecases/erp/costing/adjustments';
import { readUnsettledBills } from '@/app-layer/usecases/erp/costing/bills';
import { assignErpItemCostClass, assignErpWarehouseBook, createErpCostClass } from '@/app-layer/usecases/erp/costing/setup';
import { stockPositionsInTx } from '@/app-layer/usecases/erp/costing/month-stock';
import { getErpStockReconciliation, listErpGoodsNotBilled } from '@/app-layer/usecases/erp/costing/reconciliation';
import { recordErpDeliveryOutcome } from '@/app-layer/usecases/erp/delivery-outcomes';
import { draftErpJournal, journalTriggerReason, postErpJournal } from '@/app-layer/usecases/erp/journals';
import { receiveErpPurchaseOrder } from '@/app-layer/usecases/erp/purchase-receipts';
import { returnErpSalesOrder } from '@/app-layer/usecases/erp/sales-order-stock';

jest.mock('@/lib/erp/stock-brake', () => ({ ERP_STOCK_WRITES_ACTIVE: true }));
jest.mock('@/lib/erp/posting-brake', () => ({ ERP_POSTING_ACTIVE: true }));
jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { __esModule: true, ...actual, scanBuffer: async () => ({ status: 'CLEAN' as const }) };
});
jest.setTimeout(300_000);

const REAL_TIMERS = [
    'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout',
] as const;
const [MAY, JUNE] = ['2026-05', '2026-06'];

const prisma: PrismaClient = prismaTestClient();
const world = ledgerWorld(prisma, 'erpstkclose', { explicitT1: true });
const closes = closeWorld(prisma, world);
let c: CostingWorld;
let company: CloseCompany;
let w: StockWarehouse;
let w2: StockWarehouse;
let item: StockItemRecord;
let order: Awaited<ReturnType<CostingWorld['received']>>['order'];

beforeAll(async () => {
    jest.useFakeTimers({ now: new Date('2026-05-20T10:00:00Z'), advanceTimers: true, doNotFake: [...REAL_TIMERS] });
    await world.setUp();
    c = await costingWorld(prisma, world);
    await openErpFiscalPeriod(c.clerk, c.bookId, { periodCode: JUNE });
    await c.policy();
    company = await closes.companyOf(c.bookId);
    w = await c.warehouse();
    w2 = await c.warehouse();
    item = await c.stock.item();
});
afterAll(async () => {
    jest.useRealTimers();
    for (const remove of closeTables(prisma)) await remove({ where: { tenantId: { in: world.tenants } } });
    await c?.tearDown();
    await prisma.$disconnect();
});

const reading = (periodCode: string): Promise<CloseSourceReading> =>
    runInTenantContext(c.owner, async (db) => readCloseSourceInTx(db, await readCloseScopeInTx(db, world.T1, c.bookId, periodCode), 'INVENTORY'));
const blockers = async (periodCode: string) => (await reading(periodCode)).blockers.map((b) => [b.code, b.ref, b.count]);
const figures = async (periodCode: string) => (await reading(periodCode)).figures.map((f) => [f.figure, f.accountCode, f.ledgerMinor, f.sourceMinor, f.differenceMinor]);
const report = (periodCode: string, over: Partial<Parameters<typeof getErpStockReconciliation>[2]> = {}) => getErpStockReconciliation(company.reader, c.bookId, { periodCode, ...over });
const start = (periodCode: string) => startErpCloseRun(c.owner, { bookId: c.bookId, periodCode, commandId: closeCommand() });
const inventoryLine = async (runId: string) => {
    const line = (await getErpCloseRun(c.owner, c.bookId, runId)).items.find((i) => i.itemCode === 'INVENTORY');
    if (!line) throw new Error('A close has an inventory line.');
    return line;
};
async function closeAgain(runId: string, periodCode: string) {
    await company.signAll(runId);
    const { version } = await getErpCloseRun(c.owner, c.bookId, runId);
    const frozen = await freezeErpCloseRun(c.owner, c.bookId, runId, { expectedVersion: version });
    await lockErpCloseRun(c.controller, c.bookId, runId, { expectedVersion: frozen.version });
    expect((await company.period(periodCode)).status).toBe('CLOSED');
}
/** Close the month past every usecase. P18's own guard asks for a locked run first, so it is given one. */
async function writeClosed(periodCode: string): Promise<string> {
    const { id, version } = await company.period(periodCode);
    try {
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-book:${c.bookId}`);
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(`UPDATE "ErpCloseRun" SET "closeStatus" = 'LOCKED', "lockedByUserId" = $2, "lockedAt" = now(), "lockedPeriodVersion" = $3 WHERE "periodId" = $1 AND "closeStatus" IN ('OPEN', 'PROVISIONAL')`, id, world.user.controller, version + 1);
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'origin'`);
            await tx.$executeRawUnsafe(`UPDATE "ErpFiscalPeriod" SET "status" = 'CLOSED', "version" = "version" + 1, "closedAt" = now(), "closedByUserId" = $2 WHERE "id" = $1`, id, world.user.controller);
        });
        return 'written';
    } catch (err) {
        return journalTriggerReason(err) ?? String(err);
    }
}

describe('a month of stock', () => {
    let runId = '';
    let freightLine = '';

    it('is held by movements nobody valued and by a bill the next run would settle', async () => {
        const bought = await c.received(w, item.id, '10', '60');
        ({ order } = bought);
        freightLine = bought.lineId;
        const { order: sale, movementId } = await c.sold(w, item.id, '4');
        await recordErpDeliveryOutcome(c.clerk, sale.id, { movementId, outcome: 'DELIVERED', commandId: stockCommand() });
        await returnErpSalesOrder(c.clerk, sale.id, { lines: [{ lineId: sale.lines[0].id, binId: w.a1, quantity: '1' }], commandId: stockCommand() });
        await c.moved(w, w2, item.id, '2');
        expect((await blockers(MAY)).map(([code]) => code)).toEqual(expect.arrayContaining(['STOCK_NOT_READ']));
        const seen = await report(MAY);
        expect(seen.items.map((i) => [i.warehouseCode, i.journalQuantity, i.valuedQuantity, i.notReadQuantity, i.unexplainedQuantity])).toEqual(expect.arrayContaining([[w.code, '5', '0', '5', '0'], [w2.code, '2', '0', '2', '0']]));
        await c.run();
        expect(await blockers(MAY)).toEqual([]);

        const bill = await c.bill(65_000, 0);
        const match = await c.matchBill(bill.id, order, 10, 0, 6500);
        if (match.state !== 'MATCHED') await decideErpBillMatch(c.controller, match.id, { expectedVersion: match.version, decision: 'ACCEPT', reviewCode: 'PRICE_AGREED' });
        await c.postBill(bill.id);
        expect(await blockers(MAY)).toEqual([['STOCK_BILL_NOT_SETTLED', `PO-${String(order.orderNumber).padStart(4, '0')}/1`, 1]]);
        await c.run();
        await c.adjust({ kind: 'LANDED_COST', causeCode: 'FREIGHT', amount: '20', shareBasis: 'VALUE', otherAccount: '6021', lines: [{ targetId: freightLine }] });
        expect(await blockers(MAY)).toEqual([['STOCK_NOT_POSTED', '2026-05-20', expect.any(Number)]]);
        await c.run();
    });

    it('agrees figure by figure, goods not billed apart from the stock', async () => {
        // Ten at 65.00 and 20.00 of freight, seven of them still here.
        const r = await reading(MAY);
        expect(r).toMatchObject({ applies: true, agrees: true, blockers: [] });
        expect(await figures(MAY)).toEqual([['ACCOUNT_BALANCE', '304', '46900', '46900', '0'], ['GOODS_NOT_BILLED', '4019', '0', '0', '0']]);
        const seen = await report(MAY);
        expect(seen).toMatchObject({ live: true, startDay: '2026-05-01', endDay: '2026-05-31', items: [], waiting: [], onTheWay: [{ accountCode: '304', openingMinor: '0', closingMinor: '0' }] });
        const { late, differs, count } = await runInTenantContext(c.owner, (db) => stockPositionsInTx(db, world.T1, c.bookId, '2026-05-31'));
        expect({ count, late: late.count, differs: differs.count }).toEqual({ count: 2, late: 0, differs: 0 });
        const one = seen.warehouses.find((x) => x.warehouseId === w.id);
        expect(one).toMatchObject({ accountCode: '304', opening: { quantity: '0', valueMinor: '0' }, in: { quantity: '11', valueMinor: '66000' }, out: { quantity: '-6', valueMinor: '-36000' }, closing: { quantity: '5' } });
        expect(seen.warehouses.reduce((sum, x) => sum + Number(x.closing.valueMinor), 0)).toBe(46_900);
        expect(seen.accounts.map((a) => [a.accountKind, a.accountCode, a.differenceMinor, a.otherJournals.count])).toEqual([['INVENTORY', '304', '0', 0], ['RECEIVED', '4019', '0', 0]]);
        expect((await report(MAY, { warehouseId: w2.id })).warehouses.map((x) => x.warehouseCode)).toEqual([w2.code]);
    });

    it('is not held by a bill whose goods are still on their way', async () => {
        const other = await c.stock.item();
        const bought = await c.purchase(w.id, [{ itemId: other.id, quantity: '2', unitPrice: '15' }]);
        const bill = await c.bill(3000, 0);
        const match = await c.matchBill(bill.id, bought, 2, 0, 1500);
        if (match.state !== 'MATCHED') await decideErpBillMatch(c.controller, match.id, { expectedVersion: match.version, decision: 'ACCEPT', reviewCode: 'QUANTITY_AGREED' });
        await c.postBill(bill.id);
        await c.run();
        expect((await runInTenantContext(c.owner, (db) => readUnsettledBills(db, world.T1, c.bookId, '2026-05-31', 5))).count).toBe(0);
        expect(await reading(MAY)).toMatchObject({ agrees: true, blockers: [] });
        expect((await figures(MAY))[1]).toEqual(['GOODS_NOT_BILLED', '4019', '3000', '3000', '0']);
        // Billed and not here yet: owed goods, not money.
        expect((await listErpGoodsNotBilled(company.reader, c.bookId)).lines).toEqual([expect.objectContaining({ sku: other.sku, receivedQuantity: '0', billedQuantity: '2', openMinor: '-3000', openSince: null, ageDays: null })]);
        await c.receive(bought, w.a1, '2');
        await c.run();
        expect((await listErpGoodsNotBilled(company.reader, c.bookId)).lines).toEqual([]);
    });

    it('takes no balance stated by hand any more', async () => {
        const stated = { bookId: c.bookId, periodCode: MAY, sourceCode: 'INVENTORY', asOfDay: '2026-05-31', balances: [{ accountCode: '304', balance: '1' }], pending: [], evidenceReference: 'COUNT-1', commandId: closeCommand() };
        expect(await reasonOf(importErpCloseBalances(c.owner, stated))).toBe('ERP_CLOSE_IMPORT_STOCK_LIVE');
    });

    it('is signed for what was read: a value booked after it makes the signature stale', async () => {
        runId = (await start(MAY)).id;
        const line = await inventoryLine(runId);
        await signErpCloseItem(c.owner, c.bookId, runId, 'INVENTORY', { expectedVersion: line.version });
        const pool = await prisma.erpValuePool.findFirstOrThrow({ where: { warehouseId: w.id, itemId: item.id } });
        const down = await c.prepare({ kind: 'WRITE_DOWN', causeCode: 'DAMAGED', lines: [{ targetId: pool.id, amount: '10' }] });
        expect(await blockers(MAY)).toEqual([['STOCK_COST_UNDECIDED', String(down.adjustmentNo), 1]]);
        await approveErpCostAdjustment(c.controller, down.id, { expectedVersion: down.version, contentHash: down.contentHash });
        await c.run();
        expect((await refreshErpCloseRun(c.owner, c.bookId, runId)).staleItems).toContain('INVENTORY');
        expect((await inventoryLine(runId)).itemStatus).toBe('STALE');
    });

    it('does not close over goods with no cost, whoever writes it', async () => {
        const found = await c.stock.item();
        const opened = await c.warehouse((x) => [{ itemId: found.id, binId: x.a1, quantity: '10' }]);
        await c.sold(opened, found.id, '4');
        await c.run();
        expect(await blockers(MAY)).toEqual([['STOCK_COST_MISSING', `${opened.code}/${found.sku}`, 1], ['STOCK_BEHIND', `${opened.code}/${found.sku}`, 1]]);
        const [held] = (await report(MAY)).items;
        expect(held).toMatchObject({ sku: found.sku, journalQuantity: '6', valuedQuantity: '0', waitingQuantity: '6', unexplainedQuantity: '0', recordCount: 2 });
        expect(held.records.map((r) => [r.recordKind, r.holdCode, r.quantity, r.movementNumber === null])).toEqual(expect.arrayContaining([['WAITING', 'OPENING_COST', '10', true], ['WAITING', 'BEHIND', '-4', false]]));

        await company.signAll(runId);
        const { version } = await getErpCloseRun(c.owner, c.bookId, runId);
        const frozen = await freezeErpCloseRun(c.owner, c.bookId, runId, { expectedVersion: version });
        const refusal = await lockErpCloseRun(c.controller, c.bookId, runId, { expectedVersion: frozen.version }).catch((e) => e);
        expect(refusal.details).toMatchObject({ reason: 'ERP_CLOSE_NOT_CURRENT', holds: [{ itemCode: 'INVENTORY', agrees: false, blockers: [{ code: 'STOCK_COST_MISSING' }, { code: 'STOCK_BEHIND' }] }] });
        const period = await company.period(MAY);
        expect(await reasonOf(closeErpFiscalPeriod(c.controller, period.id, { expectedVersion: period.version }))).toBe('ERP_STOCK_NOT_COSTED');
        expect(await writeClosed(MAY)).toBe('ERP_STOCK_NOT_COSTED');

        const opening = await prisma.erpCostHold.findFirstOrThrow({ where: { itemId: found.id, movementLineId: null } });
        await c.adjust({ kind: 'STATED_COST', causeCode: 'OPENING_BALANCE', otherAccount: '101', lines: [{ targetId: opening.id, amount: '600' }] });
        await c.run();
        expect(await reading(MAY)).toMatchObject({ agrees: true });
    });

    it('locks, and nobody who may not decide it can', async () => {
        const { version } = await getErpCloseRun(c.owner, c.bookId, runId);
        await expect(lockErpCloseRun(c.clerk, c.bookId, runId, { expectedVersion: version })).rejects.toMatchObject({ status: 403 });
        await closeAgain(runId, MAY);
    });
});

describe('after the month is closed', () => {
    it('goods that moved in it are valued in the next month, and explained by quantity and amount', async () => {
        jest.setSystemTime(new Date('2026-06-03T10:00:00Z'));
        const late = await c.purchase(w.id, [{ itemId: item.id, quantity: '3', unitPrice: '50' }]);
        await receiveErpPurchaseOrder(c.clerk, late.id, { lines: [{ orderLineId: late.lines[0].id, binId: w.a1, quantity: '3' }], occurredAt: '2026-05-29T09:00:00Z', commandId: stockCommand() });
        await c.run();
        const may = await reading(MAY);
        expect(may).toMatchObject({ agrees: true, blockers: [], explained: [{ code: 'STOCK_VALUED_LATER', ref: `${w.code}/${item.sku}`, quantity: '3', amountMinor: '15000', count: 1 }] });
        const [row] = (await report(MAY)).items;
        expect(row).toMatchObject({ warehouseCode: w.code, sku: item.sku, lateQuantity: '3', lateMinor: '15000', unexplainedQuantity: '0' });
        expect(row.records).toEqual([expect.objectContaining({ recordKind: 'VALUED_LATER', effect: 'RECEIPT', occurredDay: '2026-05-29', entryDay: '2026-06-01', quantity: '3', amountMinor: '15000', purchaseOrderId: late.id, movementNumber: expect.any(Number) })]);
        expect(await figures(JUNE)).toEqual(expect.arrayContaining([['GOODS_NOT_BILLED', '4019', '-15000', '-15000', '0']]));
    });

    it('lists what came in and was not billed, with its age', async () => {
        const open = await listErpGoodsNotBilled(company.reader, c.bookId, { asOf: '2026-06-08' });
        expect(open).toMatchObject({ openMinor: '15000', withoutOrderMinor: '0', nextCursor: null });
        expect(open.lines).toEqual([expect.objectContaining({ supplierLabel: 'Synthetic Supplies EOOD', sku: item.sku, receivedQuantity: '3', billedQuantity: '0', openMinor: '15000', openSince: '2026-05-29', ageDays: 10 })]);
        // By the end of May nothing of it was in the books.
        expect((await listErpGoodsNotBilled(company.reader, c.bookId, { asOf: '2026-05-31' })).lines).toEqual([]);
        await expect(listErpGoodsNotBilled(company.reader, c.bookId, { asOf: '31.05.2026' })).rejects.toMatchObject({ status: 400 });
    });

    it('takes a late cost when it is opened again, and closes a second time', async () => {
        const period = await company.period(MAY);
        const asked = await requestErpPeriodReopening(c.owner, { bookId: c.bookId, periodCode: MAY, periodVersion: period.version, requestCode: 'LATE_DOCUMENT', evidenceReference: 'FREIGHT-2', commandId: closeCommand() });
        await decideErpPeriodReopening(c.controller, c.bookId, asked.id, { decision: 'APPROVE', expectedVersion: asked.version });
        const receipt = await prisma.erpStockMovementLine.findFirstOrThrow({ where: { sourceLineId: order.lines[0].id, kind: 'RECEIPT' } });
        await c.adjust({ kind: 'LANDED_COST', causeCode: 'FREIGHT', amount: '30', shareBasis: 'VALUE', day: '2026-05-25', otherAccount: '6021', lines: [{ targetId: receipt.id }] });
        await c.run();
        const freight = await prisma.erpValueEntry.findMany({ where: { bookId: c.bookId, effect: 'LANDED_COST' }, orderBy: { entryNo: 'desc' }, take: 1 });
        expect(freight.map((e) => [e.entryDay.toISOString().slice(0, 10), e.late])).toEqual([['2026-05-25', false]]);
        const again = await start(MAY);
        expect(await reading(MAY)).toMatchObject({ agrees: true, explained: [{ quantity: '3' }] });
        await closeAgain(again.id, MAY);
    });
});

describe('what did not come from stock', () => {
    it('is not posted on the stock account by hand', async () => {
        const lines = [closeLine('304', 'DEBIT', '5.00'), closeLine('101', 'CREDIT', '5.00')];
        const answer = await reasonOf(draftErpJournal(c.clerk, c.bookId, { commandId: closeCommand(), entryDate: '2026-06-03', lines }).then((j) => postErpJournal(c.controller, j.id, { expectedVersion: j.version })));
        expect(answer).toBe('ERP_CONTROL_ACCOUNT_PROTECTED');
    });

    it('shows as a difference with its journal where another system did, on each account apart', async () => {
        const other = await company.post('2026-06-03', [closeLine('304', 'DEBIT', '5.00'), closeLine('101', 'CREDIT', '5.00')], 'INVENTORY');
        const byHand = await draftErpJournal(c.clerk, c.bookId, { commandId: closeCommand(), entryDate: '2026-06-03', lines: [closeLine('6021', 'DEBIT', '7.00'), closeLine(COST_ACCOUNTS.receivedAccount, 'CREDIT', '7.00')] });
        await postErpJournal(c.controller, byHand.id, { expectedVersion: byHand.version });
        const june = await reading(JUNE);
        expect(june.agrees).toBe(false);
        expect(june.figures.map((f) => [f.figure, f.differenceMinor])).toEqual([['ACCOUNT_BALANCE', '500'], ['GOODS_NOT_BILLED', '-700']]);
        const { accounts } = await report(JUNE);
        expect(accounts.map((a) => [a.accountCode, a.differenceMinor, a.otherJournals.journals.map((j) => [j.journalId, j.amountMinor])])).toEqual([
            ['304', '500', [[other, '500']]], ['4019', '-700', [[byHand.id, '-700']]],
        ]);
    });

    it('names an item whose layers or quantities are not whole', async () => {
        const cls = await createErpCostClass(c.owner, { code: 'FIFO', label: 'Oldest first' });
        await c.policy({ costClassId: cls.id, costMethod: 'FIFO', effectiveFrom: '2026-06-01' });
        const layered = await c.stock.item();
        await assignErpItemCostClass(c.owner, cls.id, { itemIds: [layered.id] });
        await c.received(w, layered.id, '2', '10');
        await c.run();
        expect(await blockers(JUNE)).toEqual([]);
        const pool = await prisma.erpValuePool.findFirstOrThrow({ where: { itemId: layered.id } });
        const line = await prisma.erpStockMovementLine.findFirstOrThrow({ where: { itemId: layered.id } });
        const break_ = (sql: string, ...values: unknown[]) => prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(sql, ...values);
        });
        await break_('UPDATE "ErpCostLayer" SET "valueMinor" = "valueMinor" - 1 WHERE "poolId" = $1', pool.id);
        await break_('UPDATE "ErpStockMovementLine" SET "onHandDelta" = 3 WHERE "id" = $1', line.id);
        const ref = `${w.code}/${layered.sku}`;
        expect(await blockers(JUNE)).toEqual([['STOCK_QUANTITY_DIFFERS', ref, 1], ['STOCK_LAYERS_DIFFER', ref, 1]]);
        expect((await report(JUNE)).items).toEqual(expect.arrayContaining([expect.objectContaining({ sku: layered.sku, journalQuantity: '3', valuedQuantity: '2', unexplainedQuantity: '1' })]));
    });

    it('is read a page at a time, by its own workspace and by who may see values', async () => {
        const whole = await report(MAY);
        expect(whole.items.length).toBeGreaterThan(0);
        const [first] = whole.items;
        expect((await report(MAY, { cursor: `${first.warehouseId}:${first.itemId}` })).items).toEqual(whole.items.slice(1));
        await expect(report(MAY, { cursor: 'nonsense' })).rejects.toMatchObject({ status: 400 });
        const stranger = await world.ctxOf(world.T2, 'owner2');
        for (const asked of [() => getErpStockReconciliation(stranger, c.bookId, { periodCode: MAY }), () => listErpGoodsNotBilled(stranger, c.bookId)]) await expect(asked()).rejects.toMatchObject({ status: 404 });
        const without = { ...company.reader, appPermissions: { ...company.reader.appPermissions, erp_accounting: { ...company.reader.appPermissions.erp_accounting, view: false } } };
        for (const asked of [() => getErpStockReconciliation(without, c.bookId, { periodCode: MAY }), () => listErpGoodsNotBilled(without, c.bookId)]) await expect(asked()).rejects.toMatchObject({ status: 403 });
    });
});

describe('a month that ended before the first warehouse came in', () => {
    it('keeps the balance a person states, and still waits for goods dated back into it', async () => {
        const later = await closes.company(['2026-05', '2026-06']);
        await later.post('2026-05-10', [closeLine('302', 'DEBIT', '40.00'), closeLine('101', 'CREDIT', '40.00')], 'INVENTORY');
        const early = await c.stock.erpWarehouse(undefined, new Date('2026-05-05T08:00:00Z'));
        await assignErpWarehouseBook(c.owner, later.bookId, { warehouseId: early.id });
        const read = (periodCode: string) => runInTenantContext(c.owner, async (db) => readCloseSourceInTx(db, await readCloseScopeInTx(db, world.T1, later.bookId, periodCode), 'INVENTORY'));
        expect((await read(MAY)).blockers).toEqual([{ code: 'IMPORT_MISSING' }]);
        const stated = { bookId: later.bookId, sourceCode: 'INVENTORY', balances: [{ accountCode: '302', balance: '40' }], pending: [], evidenceReference: 'COUNT-1' };
        await importErpCloseBalances(c.owner, { ...stated, periodCode: MAY, asOfDay: '2026-05-31', commandId: closeCommand() });
        expect((await read(MAY)).blockers).toEqual([{ code: 'IMPORT_NOT_REVIEWED', ref: '1' }]);
        expect(await reasonOf(importErpCloseBalances(c.owner, { ...stated, periodCode: JUNE, asOfDay: '2026-06-30', commandId: closeCommand() }))).toBe('ERP_CLOSE_IMPORT_STOCK_LIVE');
        // Nobody valued the 40.00 that stood on the account when the warehouse came in empty.
        expect((await read(JUNE)).figures).toEqual([expect.objectContaining({ accountCode: '302', differenceMinor: '4000' })]);

        const bought = await c.purchase(early.id, [{ itemId: item.id, quantity: '1' }]);
        await receiveErpPurchaseOrder(c.clerk, bought.id, { lines: [{ orderLineId: bought.lines[0].id, binId: early.a1, quantity: '1' }], occurredAt: '2026-05-12T09:00:00Z', commandId: stockCommand() });
        expect((await read(MAY)).blockers.map((b) => b.code)).toEqual(['IMPORT_NOT_REVIEWED', 'STOCK_NOT_READ']);
        const period = await later.period(MAY);
        expect(await reasonOf(closeErpFiscalPeriod(c.controller, period.id, { expectedVersion: period.version }))).toBe('ERP_STOCK_NOT_COSTED');
    });
});
