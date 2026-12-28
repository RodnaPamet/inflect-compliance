/**
 * The independent review of stock and purchasing (Inflect Business P25.H): the
 * phase's release gate, its failure and recovery exercises and the attacks the
 * building steps did not make, over an ERP-only workspace and the real
 * database. Who may do what, on every route, is `erp-stock-review-boundaries`.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { stockCommand, type StockItemRecord, type StockWarehouse } from '../helpers/erp-stock-fixture';
import { stockReviewWorld, type StockReviewWorld } from '../helpers/erp-stock-review-fixture';
import { runInTenantContext } from '@/lib/db-context';
import { stockDayOf } from '@/lib/erp/stock';
import { dayAsDate, periodBounds } from '@/lib/erp/books';
import { dispatchErpStock, receiveErpStock, relocateErpStock, releaseErpStock, reserveErpStock } from '@/app-layer/usecases/erp/stock-movements';
import { dispatchErpStockTransfer, receiveErpStockTransfer } from '@/app-layer/usecases/erp/stock-transfers';
import { reportMissingStock, resolveStockException } from '@/app-layer/usecases/erp/stock-exceptions';
import { getErpStockConservation, getErpWarehouseRecovery } from '@/app-layer/usecases/erp/stock-recovery';
import { freezeErpWarehouse, unfreezeErpWarehouse } from '@/app-layer/usecases/erp/warehouse-freeze';
import { getErpStockAvailability, getErpWarehouseJournal, listErpStockBalances, reconcileWarehouse } from '@/app-layer/usecases/erp/stock-reads';
import { getErpWarehouse } from '@/app-layer/usecases/erp/warehouses';
import { createErpOutlet } from '@/app-layer/usecases/erp/outlets';
import { readErpDeliveryAttribution, recordErpDeliveryOutcome } from '@/app-layer/usecases/erp/delivery-outcomes';
import { dispatchErpSalesOrder, reserveErpSalesOrder, returnErpSalesOrder, returnUndeliveredErpSalesOrder } from '@/app-layer/usecases/erp/sales-order-stock';
import { decideErpBillMatch } from '@/app-layer/usecases/erp/bill-matches';
import { cancelErpPurchaseOrder, closeErpPurchaseOrder } from '@/app-layer/usecases/erp/purchase-orders';
import { getErpBillMatchForDesk, getErpPurchaseOrderForDesk, listErpBillMatchesNamed } from '@/app-layer/usecases/erp/purchasing-screens';
import { purgeSoftDeletedTenants, TENANT_PURGE_RETAINED } from '@/app-layer/usecases/tenant-purge';

jest.mock('@/lib/erp/stock-brake', () => ({ ERP_STOCK_WRITES_ACTIVE: true }));
jest.mock('@/lib/erp/posting-brake', () => ({ ERP_POSTING_ACTIVE: true }));
jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { __esModule: true, ...actual, scanBuffer: async () => ({ status: 'CLEAN' as const }) };
});

/** The act that is cut off after it has written its movement and before it commits. */
let mockInterrupted: string | null = null;
jest.mock('@/app-layer/events/audit', () => {
    const actual = jest.requireActual<typeof import('@/app-layer/events/audit')>('@/app-layer/events/audit');
    return {
        ...actual,
        logEvent: (...args: Parameters<typeof actual.logEvent>) =>
            args[2].action === mockInterrupted ? Promise.reject(new Error('interrupted')) : actual.logEvent(...args),
    };
});

const prisma: PrismaClient = prismaTestClient();
const world = ledgerWorld(prisma, 'erpsrv', { explicitT1: true });
const { T1 } = world;
let r: StockReviewWorld;

const ZERO = '0';
/** One item with this much in one bin of a new warehouse. */
async function opened(quantity: string, tracking: 'NONE' | 'LOT' = 'NONE'): Promise<{ item: StockItemRecord; w: StockWarehouse }> {
    const item = await r.stock.item(tracking);
    const w = await r.stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity, ...(tracking === 'LOT' ? { lotCode: 'L0' } : {}) }]);
    return { item, w };
}
const at = async (itemId: string, warehouseId?: string): Promise<string> => {
    const { totals } = await getErpStockAvailability(r.clerk, { itemId, warehouseId });
    return `${totals.onHand}/${totals.available}/${totals.inTransit}`;
};
const conserved = async (itemId: string) => (await getErpStockConservation(r.clerk, { itemId })).items[0];

/**
 * Balances and reservations worked out from the journal's lines alone, by
 * nothing the product uses, against what is stored. Empty where they agree.
 */
async function differences(tenantId = T1): Promise<unknown[]> {
    return prisma.$queryRawUnsafe(
        `WITH j AS (SELECT "balanceKey" k, SUM("onHandDelta") h, SUM("reservedDelta") v FROM "ErpStockMovementLine" WHERE "tenantId" = $1 GROUP BY 1),
              b AS (SELECT "balanceKey" k, "onHand" h, "reserved" v FROM "ErpStockBalance" WHERE "tenantId" = $1),
              q AS (SELECT "balanceKey" k, SUM("quantity" - "consumed" - "released") v FROM "ErpStockReservation" WHERE "tenantId" = $1 GROUP BY 1)
         SELECT COALESCE(j.k, b.k, q.k) AS key, j.h::text AS "journal", b.h::text AS "stored", j.v::text AS "journalHeld", b.v::text AS "storedHeld", q.v::text AS "reservations"
           FROM j FULL JOIN b ON b.k = j.k FULL JOIN q ON q.k = COALESCE(j.k, b.k)
          WHERE COALESCE(j.h, 0) <> COALESCE(b.h, 0) OR COALESCE(j.v, 0) <> COALESCE(b.v, 0) OR COALESCE(q.v, 0) <> COALESCE(b.v, 0)
             OR b.h < 0 OR b.v < 0 OR b.v > b.h`, tenantId);
}

beforeAll(async () => {
    await world.setUp();
    r = await stockReviewWorld(prisma, world);
}, 90_000);
beforeEach(() => { mockInterrupted = null; });
afterAll(async () => {
    await r.tearDown();
    await prisma.$disconnect();
}, 90_000);

describe('the release gate', () => {
    it('ten opened, four reserved and sent: six on hand, six available, and a replay changes nothing', async () => {
        const { item, w } = await opened('10');
        const held = await reserveErpStock(r.clerk, { warehouseId: w.id, lines: [{ itemId: item.id, quantity: '4' }], commandId: stockCommand() });
        expect(await at(item.id)).toBe('10/6/0');
        const [reservation] = await prisma.erpStockReservation.findMany({ where: { tenantId: T1, itemId: item.id } });
        expect(held.movement.lines).toHaveLength(1);
        const out = { warehouseId: w.id, reservations: [{ reservationId: reservation.id }], commandId: stockCommand() };
        expect((await dispatchErpStock(r.clerk, out)).replayed).toBe(false);
        expect(await at(item.id)).toBe('6/6/0');
        const before = await prisma.erpStockMovement.count({ where: { tenantId: T1 } });
        for (let i = 0; i < 3; i++) expect((await dispatchErpStock(r.clerk, out)).replayed).toBe(true);
        expect(await prisma.erpStockMovement.count({ where: { tenantId: T1 } })).toBe(before);
        expect(await at(item.id)).toBe('6/6/0');
        expect(await differences()).toEqual([]);
    });

    it.each([2, 10])('%i people sending the last unit at once: one of them does', async (people) => {
        const { item, w } = await opened('1');
        const sent = await Promise.all(Array.from({ length: people }, () =>
            reasonOf(dispatchErpStock(r.clerk, { warehouseId: w.id, lines: [{ itemId: item.id, quantity: '1' }], commandId: stockCommand() }))));
        expect(sent.filter((x) => x === 'resolved')).toHaveLength(1);
        expect(new Set(sent.filter((x) => x !== 'resolved'))).toEqual(new Set(['ERP_STOCK_INSUFFICIENT']));
        expect(await at(item.id)).toBe('0/0/0');
        expect(await prisma.erpStockMovement.count({ where: { tenantId: T1, warehouseId: w.id, kind: 'DISPATCH' } })).toBe(1);
    });

    it('the last unit asked for by a hold, a hold for a sale, a transfer and a dispatch at once goes to one of them', async () => {
        const { item, w } = await opened('1');
        const other = await r.stock.erpWarehouse();
        const order = await r.salesOrder(w.id, [{ itemId: item.id, quantity: '1' }]);
        const lines = [{ itemId: item.id, quantity: '1' }];
        const outcome = await Promise.all([
            reasonOf(reserveErpStock(r.clerk, { warehouseId: w.id, lines, commandId: stockCommand() })),
            reasonOf(reserveErpSalesOrder(r.clerk, order.id, { commandId: stockCommand() })),
            reasonOf(dispatchErpStockTransfer(r.clerk, { fromWarehouseId: w.id, toWarehouseId: other.id, lines, commandId: stockCommand() })),
            reasonOf(dispatchErpStock(r.clerk, { warehouseId: w.id, lines, commandId: stockCommand() })),
        ]);
        expect(outcome.filter((x) => x === 'resolved')).toHaveLength(1);
        expect(await differences()).toEqual([]);
        expect((await conserved(item.id)).state).toBe('CONSERVED');
    });

    it('one delivery across two lots takes the units of each, and the company keeps its count', async () => {
        const item = await r.stock.item('LOT', { expiry: true });
        const w = await r.stock.erpWarehouse();
        const day = (n: number) => stockDayOf(new Date(Date.now() + n * 86_400_000));
        await receiveErpStock(r.clerk, {
            warehouseId: w.id, commandId: stockCommand(),
            lines: [{ itemId: item.id, binId: w.a1, quantity: '6', lotCode: 'LATE', expiryDay: day(90) }, { itemId: item.id, binId: w.b1, quantity: '3', lotCode: 'SOON', expiryDay: day(20) }],
        });
        const order = await r.salesOrder(w.id, [{ itemId: item.id, quantity: '5' }]);
        await reserveErpSalesOrder(r.clerk, order.id, { commandId: stockCommand() });
        const { movement } = await dispatchErpSalesOrder(r.clerk, order.id, { commandId: stockCommand() });
        expect(movement.lines.map((l) => `${l.lotCode}:${l.onHandDelta}`).sort()).toEqual(['LATE:-2', 'SOON:-3']);
        expect(await at(item.id)).toBe('4/4/0');
        expect(await differences()).toEqual([]);
    });
});

describe('the failure exercise: four of ten sent, the receipt cut off, one unit missing', () => {
    it('six stay, three arrive, one is on its way and unresolved, and both journals say so', async () => {
        const { item, w: source } = await opened('10');
        const destination = await r.stock.erpWarehouse();
        const send = { fromWarehouseId: source.id, toWarehouseId: destination.id, lines: [{ itemId: item.id, quantity: '4' }], documentRef: 'WB-1', commandId: stockCommand() };
        const { transfer } = await dispatchErpStockTransfer(r.clerk, send);
        const receipt = { lines: [{ transferLineId: transfer.lines[0].id, binId: destination.a1, quantity: '3' }], commandId: stockCommand() };

        mockInterrupted = 'ERP_STOCK_TRANSFER_RECEIVED';
        await expect(receiveErpStockTransfer(r.clerk, transfer.id, receipt)).rejects.toThrow('interrupted');
        mockInterrupted = null;
        expect(await at(item.id)).toBe('6/6/4');
        // Whoever does not know whether it was sent sends it again.
        expect((await dispatchErpStockTransfer(r.clerk, send)).replayed).toBe(true);
        expect((await receiveErpStockTransfer(r.clerk, transfer.id, receipt)).replayed).toBe(false);
        expect((await receiveErpStockTransfer(r.clerk, transfer.id, receipt)).replayed).toBe(true);
        const { exception } = await reportMissingStock(r.clerk, { transferId: transfer.id, transferLineId: transfer.lines[0].id, quantity: '1', commandId: stockCommand() });

        expect(await r.stock.balance(source.id, item.id)).toBe('6/0');
        expect(await r.stock.balance(destination.id, item.id)).toBe('3/0');
        expect(await conserved(item.id)).toMatchObject({ state: 'CONSERVED', onHand: '9', inTransit: '1', missing: '1', journal: '10', accounted: '10' });

        const journal = async (w: StockWarehouse) => (await getErpWarehouseJournal(r.clerk, w.id, { itemId: item.id })).items;
        const [ofSource, ofDestination] = [await journal(source), await journal(destination)];
        const told = (rows: typeof ofSource) => rows.map((l) => `#${l.movement.movementNumber} ${l.kind} ${l.onHandDelta}`);
        // The evidence the exercise asks for: both journals and the exception.
        process.stdout.write(`P25.H failure exercise\n  source ${source.code}: ${told(ofSource).join('; ')}\n  destination ${destination.code}: ${told(ofDestination).join('; ')}\n  exception ${exception.id} (${exception.state}, ${exception.quantity})\n`);
        const total = (rows: typeof ofSource) => rows.reduce((sum, l) => sum + Number(l.onHandDelta), 0);
        expect([total(ofSource), total(ofDestination)]).toEqual([6, 3]);
        expect(exception).toMatchObject({ state: 'OPEN', quantity: '1' });
        expect(await differences()).toEqual([]);
    });
});

describe('the recovery rehearsal', () => {
    it('freeze, reconcile, count, correct by an approved movement: the confirmed figure carries its time throughout', async () => {
        const { item, w } = await opened('10');
        const mistaken = await receiveErpStock(r.clerk, { warehouseId: w.id, lines: [{ itemId: item.id, binId: w.a1, quantity: '5' }], commandId: stockCommand() });
        // The shelf holds eleven: five were booked, one came.
        const start = await getErpWarehouse(r.owner, w.id);
        const frozen = await freezeErpWarehouse(r.owner, w.id, { expectedVersion: start.warehouse.version, freezeCode: 'DISCREPANCY' });
        const during = (await getErpStockAvailability(r.clerk, { itemId: item.id, warehouseId: w.id })).warehouses[0];
        expect(during).toMatchObject({ label: 'FROZEN', confirmedAt: frozen.frozenAt!.toISOString(), figures: expect.objectContaining({ onHand: '15' }) });
        for (const act of [
            dispatchErpStock(r.clerk, { warehouseId: w.id, lines: [{ itemId: item.id, quantity: '1' }], commandId: stockCommand() }),
            receiveErpStock(r.clerk, { warehouseId: w.id, lines: [{ itemId: item.id, binId: w.a1, quantity: '1' }], commandId: stockCommand() }),
            reserveErpStock(r.clerk, { warehouseId: w.id, lines: [{ itemId: item.id, quantity: '1' }], commandId: stockCommand() }),
        ]) expect(await reasonOf(act)).toBe('ERP_WAREHOUSE_FROZEN');

        // The journal agrees with the balances, so the difference is in what was booked, not in the figures.
        expect(await reconcileWarehouse(r.clerk, w.id)).toMatchObject({ state: 'RECONCILED', different: 0 });
        expect((await getErpWarehouseRecovery(r.clerk, w.id)).lastMovement).toMatchObject({ id: mistaken.movement.id });
        await r.undo(mistaken.movement.id);
        await r.correct({ warehouseId: w.id, reasonCode: 'COUNT_DIFFERENCE', lines: [{ itemId: item.id, binId: w.a1, direction: 'IN', quantity: '1' }] });
        expect(await r.stock.balance(w.id, item.id)).toBe('11/0');
        // Nothing was rewritten: the mistaken receipt is still there, with its inverse after it.
        const rows = (await getErpWarehouseJournal(r.clerk, w.id, { itemId: item.id })).items.map((l) => `${l.kind}${l.onHandDelta}`).sort();
        expect(rows).toEqual(['CORRECTION-5', 'CORRECTION1', 'OPENING10', 'RECEIPT5']);

        expect(await reasonOf(unfreezeErpWarehouse(r.owner, w.id, { expectedVersion: frozen.version }))).toBe('ERP_STOCK_SECOND_PERSON');
        await unfreezeErpWarehouse(r.controller, w.id, { expectedVersion: (await getErpWarehouse(r.owner, w.id)).warehouse.version });
        expect((await getErpStockAvailability(r.clerk, { itemId: item.id, warehouseId: w.id })).warehouses[0]).toMatchObject({ label: 'LIVE', figures: expect.objectContaining({ onHand: '11' }) });
        expect(await differences()).toEqual([]);
    });
});

describe('a supplier’s bill and what arrived', () => {
    /** One bill matched and in the ledger. */
    async function postedBill() {
        const item = await r.stock.item();
        const w = await r.stock.erpWarehouse();
        const order = await r.purchase(w.id, [{ itemId: item.id, quantity: '1' }]);
        await r.receive(order, w.a1, '1');
        const bill = await r.bill(250);
        await r.matchBill(bill.id, order, 1);
        await r.postBill(bill.id);
        return bill;
    }

    it('for more than was received is held, and posts only once a second person has accepted it', async () => {
        const item = await r.stock.item();
        const w = await r.stock.erpWarehouse();
        const order = await r.purchase(w.id, [{ itemId: item.id, quantity: '10' }]);
        await r.receive(order, w.a1, '6');
        const bill = await r.bill(2500);
        const match = await r.matchBill(bill.id, order, 10);
        expect(match).toMatchObject({ state: 'BLOCKED' });
        expect(await reasonOf(r.postBill(bill.id))).toBe('ERP_BILL_MATCH_HOLDS');
        // The person who holds every key, and wrote none of it, does not post past it either.
        expect(await reasonOf(r.postBill(bill.id, r.owner))).toBe('ERP_BILL_MATCH_HOLDS');
        expect((await prisma.erpSupplierBill.findUniqueOrThrow({ where: { id: bill.id } })).journalId).toBeNull();
        expect(await r.stock.balance(w.id, item.id)).toBe('6/0');
    });

    it('is held when the delivery it was matched to is undone before it posts, until it is matched on what is there', async () => {
        const item = await r.stock.item();
        const w = await r.stock.erpWarehouse();
        const order = await r.purchase(w.id, [{ itemId: item.id, quantity: '10' }]);
        const first = await r.receive(order, w.a1, '10');
        const bill = await r.bill(2500);
        expect(await r.matchBill(bill.id, order, 10)).toMatchObject({ state: 'MATCHED' });
        await r.undo(first.movement.id);
        expect(await r.stock.balance(w.id, item.id)).toBe('0/0');
        // Nothing of the order is here any more, so the bill is for ten units nobody received.
        expect(await reasonOf(r.postBill(bill.id))).toBe('ERP_BILL_MATCH_OUTDATED');
        // The database says the same to a journal written round the usecase.
        const posted = await postedBill();
        await expect(prisma.$executeRawUnsafe(
            `INSERT INTO "ErpSourceEvent" SELECT (jsonb_populate_record(e, jsonb_build_object('id', 'forged-' || e."id", 'eventId', 'forged-' || e."eventId", 'sourceId', $2::text))).*
               FROM "ErpSourceEvent" e WHERE e."tenantId" = $1 AND e."sourceSystem" = 'ERP_BILLS' AND e."sourceId" = $3`, T1, bill.id, posted.id,
        )).rejects.toThrow(/ERP_BILL_MATCH_OUTDATED/);
        // Matched again on nothing received it is blocked; once ten are here it posts.
        expect(await r.matchBill(bill.id, order, 10, 1)).toMatchObject({ state: 'BLOCKED' });
        await r.receive(order, w.a1, '10');
        expect(await r.matchBill(bill.id, order, 10, 2)).toMatchObject({ state: 'MATCHED' });
        await r.postBill(bill.id);
        expect((await prisma.erpSupplierBill.findUniqueOrThrow({ where: { id: bill.id } })).journalId).not.toBeNull();
    });

    it('undone under a matched bill leaves an order that is closed and not cancelled, so the bill can still be settled', async () => {
        const item = await r.stock.item();
        const w = await r.stock.erpWarehouse();
        const order = await r.purchase(w.id, [{ itemId: item.id, quantity: '10' }]);
        const { movement } = await r.receive(order, w.a1, '10');
        const bill = await r.bill(2500);
        const match = await r.matchBill(bill.id, order, 10);
        expect((await getErpBillMatchForDesk(r.clerk, match.id)).outdated).toBe(false);
        await r.undo(movement.id);

        // Both places a buyer looks say that the bill waits, before anybody tries to post it.
        expect(await getErpBillMatchForDesk(r.clerk, match.id)).toMatchObject({ state: 'MATCHED', outdated: true, can: { rematch: true } });
        expect((await listErpBillMatchesNamed(r.clerk, { billId: bill.id })).items).toMatchObject([{ id: match.id, outdated: true }]);

        const now = await getErpPurchaseOrderForDesk(r.clerk, order.id);
        expect(now).toMatchObject({ status: 'APPROVED', can: { cancel: false, close: true } });
        const cancel = { expectedVersion: now.version, cancelCode: 'NOT_NEEDED' };
        expect(await reasonOf(cancelErpPurchaseOrder(r.clerk, order.id, cancel))).toBe('ERP_PURCHASE_ORDER_MATCHED');
        await expect(prisma.erpPurchaseOrder.update({
            where: { id: order.id }, data: { status: 'CANCELLED', cancelCode: 'NOT_NEEDED', endedByUserId: r.clerk.userId, endedAt: new Date(), version: { increment: 1 } },
        })).rejects.toThrow(/ERP_PURCHASE_ORDER_MATCHED/);

        // Closed, it still takes a match on what is there: nothing, so a second person decides, and the bill posts.
        await closeErpPurchaseOrder(r.clerk, order.id, { expectedVersion: now.version, closeCode: 'OTHER' });
        const again = await r.matchBill(bill.id, order, 10, 1);
        expect(again).toMatchObject({ state: 'BLOCKED' });
        await decideErpBillMatch(r.owner, again.id, { expectedVersion: again.version, decision: 'ACCEPT', reviewCode: 'QUANTITY_AGREED' });
        await r.postBill(bill.id);
        expect((await prisma.erpSupplierBill.findUniqueOrThrow({ where: { id: bill.id } })).journalId).not.toBeNull();
    });

    it('sent back in part before the bill posts asks for a second person; sent back after, it changes no posting', async () => {
        const item = await r.stock.item();
        const w = await r.stock.erpWarehouse();
        const order = await r.purchase(w.id, [{ itemId: item.id, quantity: '10' }]);
        await r.receive(order, w.a1, '10');
        const [part, rest] = [await r.bill(1500), await r.bill(1000)];
        expect(await r.matchBill(part.id, order, 6)).toMatchObject({ state: 'MATCHED' });
        expect(await r.matchBill(rest.id, order, 4)).toMatchObject({ state: 'MATCHED' });
        await r.postBill(part.id);
        await r.sendBack(order, w.a1, '1');
        // Nine are kept, six are posted: four more is one too many, as it would be had the match come after.
        expect(await reasonOf(r.postBill(rest.id))).toBe('ERP_BILL_MATCH_OUTDATED');
        expect(await r.matchBill(rest.id, order, 4, 1)).toMatchObject({ state: 'BLOCKED' });
        expect(await reasonOf(r.postBill(rest.id))).toBe('ERP_BILL_MATCH_HOLDS');
        // The posted one still answers a repeated posting with its journal.
        expect((await r.postBill(part.id)).replayed).toBe(true);
    });

    it('a delivery is undone once, and the order waits for it again', async () => {
        const item = await r.stock.item();
        const w = await r.stock.erpWarehouse();
        const order = await r.purchase(w.id, [{ itemId: item.id, quantity: '10' }]);
        const { movement } = await r.receive(order, w.a1, '4');
        await r.undo(movement.id);
        expect(await reasonOf(r.undo(movement.id))).toBe('ERP_STOCK_ALREADY_REVERSED');
        const line = await prisma.erpPurchaseOrderLine.findFirstOrThrow({ where: { tenantId: T1, orderId: order.id } });
        expect(String(line.receivedQuantity)).toBe(ZERO);
        await r.receive(order, w.a1, '10');
        expect(await r.stock.balance(w.id, item.id)).toBe('10/0');
    });

    it('never keeps more than was ordered by sending back, receiving again and undoing the return', async () => {
        const item = await r.stock.item();
        const w = await r.stock.erpWarehouse();
        const order = await r.purchase(w.id, [{ itemId: item.id, quantity: '10' }]);
        await r.receive(order, w.a1, '10');
        const { movement } = await r.sendBack(order, w.a1, '5');
        await r.receive(order, w.a1, '5');
        expect(await reasonOf(r.undo(movement.id))).toBe('ERP_PURCHASE_ORDER_OVER_RECEIPT');
        expect(await r.stock.balance(w.id, item.id)).toBe('10/0');
    });
});

describe('the month НАП is told about', () => {
    it('month-end dispatch, a delivery in parts, a return and a parcel nobody took are four different things', async () => {
        const monthBefore = (code: string) => stockDayOf(new Date(dayAsDate(periodBounds(code).startsOn).getTime() - 86_400_000)).slice(0, 7);
        const month = monthBefore(stockDayOf(new Date()).slice(0, 7));
        const earlier = monthBefore(month);
        const { startsOn } = periodBounds(month);
        const last = periodBounds(earlier).endsOn;
        const item = await r.stock.item();
        const w = await r.stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '50' }], new Date(`${earlier}-10T06:00:00.000Z`));
        const shop = await createErpOutlet(r.owner, { outletRef: 'WEB-R', outletLabel: 'Synthetic web shop', shopId: 'RF0000009', alternativeRegimeFrom: `${earlier}-01` });
        const order = await r.salesOrder(w.id, [{ itemId: item.id, quantity: '7' }], { outletId: shop.id, orderedDay: last });
        const lineId = order.lines[0].id;
        await reserveErpSalesOrder(r.clerk, order.id, { commandId: stockCommand() });
        const send = async (quantity: string, occurredAt: string) =>
            (await dispatchErpSalesOrder(r.clerk, order.id, { lines: [{ lineId, quantity }], occurredAt, commandId: stockCommand() })).movement.id;
        const outcome = (movementId: string, what: 'DELIVERED' | 'UNDELIVERED', outcomeDay: string) =>
            recordErpDeliveryOutcome(r.clerk, order.id, { movementId, outcome: what, outcomeDay, commandId: stockCommand() });
        // Sent on the last day of the month and handed over on it; sent on it and handed over in the next.
        const [first, second] = [await send('2', `${last}T10:00:00.000Z`), await send('3', `${last}T12:00:00.000Z`)];
        await outcome(first, 'DELIVERED', last);
        await outcome(second, 'DELIVERED', startsOn);
        const third = await send('2', `${month}-02T09:00:00.000Z`);
        await returnUndeliveredErpSalesOrder(r.clerk, order.id, { lines: [{ lineId, binId: w.a1, quantity: '2' }], occurredAt: `${month}-05T09:00:00.000Z`, commandId: stockCommand() });
        await outcome(third, 'UNDELIVERED', `${month}-05`);
        await returnErpSalesOrder(r.clerk, order.id, { lines: [{ lineId, binId: w.quarantine, quantity: '1' }], occurredAt: `${month}-06T09:00:00.000Z`, commandId: stockCommand() });

        const read = async (code: string) => {
            const m = await readErpDeliveryAttribution(r.clerk, { month: code, outletId: shop.id });
            const of = (rows: typeof m.delivered) => rows.map((x) => `${x.day}:${x.lines.map((l) => l.quantity).join('+')}`);
            return { delivered: of(m.delivered), returned: of(m.customerReturns), undelivered: of(m.undelivered), waiting: m.awaitingOutcome, filed: m.filed };
        };
        expect(await read(earlier)).toEqual({ delivered: [`${last}:2`], returned: [], undelivered: [], waiting: 0, filed: false });
        expect(await read(month)).toEqual({ delivered: [`${startsOn}:3`], returned: [`${month}-06:1`], undelivered: [`${month}-05:2`], waiting: 0, filed: false });
        expect(await differences()).toEqual([]);
    });
});

/** mulberry32: the same sequence for the same seed, on any machine. */
function dice(seed: number): (sides: number) => number {
    let a = seed;
    return (sides) => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4_294_967_296) * sides);
    };
}

describe('any sequence of acts leaves the balances the sum of the journal', () => {
    const SEED = 25_2026;
    const ACTS = 400;

    it(`${ACTS} acts from seed ${SEED}, the second half four at a time`, async () => {
        const roll = dice(SEED);
        const items = [await r.stock.item(), await r.stock.item('LOT'), await r.stock.item(), await r.stock.item('LOT')];
        const lotted = new Set([items[1].id, items[3].id]);
        const open = (w: StockWarehouse) => items.map((i) => ({ itemId: i.id, binId: w.a1, quantity: '20', ...(lotted.has(i.id) ? { lotCode: 'L0' } : {}) }));
        const houses = [await r.stock.erpWarehouse(open), await r.stock.erpWarehouse(open), await r.stock.erpWarehouse(open)];
        const ids = items.map((i) => i.id);
        const pick = <T,>(from: readonly T[]): T => from[roll(from.length)];
        const some = () => String(1 + roll(9));
        /** Two or three items, in an order of their own: the crossed orders a deadlock needs. */
        const asked = () => [...ids].sort(() => roll(3) - 1).slice(0, 1 + roll(3)).map((itemId) => ({ itemId, quantity: some() }));
        const inTenant = { tenantId: T1, itemId: { in: ids } };
        const reasons = new Map<string, number>();

        const act = async (which: number): Promise<unknown> => {
            const w = pick(houses);
            const commandId = stockCommand();
            const n = roll(1000);
            switch (which) {
                case 0: case 1:
                    return receiveErpStock(r.clerk, {
                        warehouseId: w.id, commandId,
                        lines: asked().map((l) => ({ ...l, binId: n % 5 === 0 ? w.quarantine : n % 2 ? w.a1 : w.b1, ...(lotted.has(l.itemId) ? { lotCode: `L${n % 3}` } : {}) })),
                    });
                case 2: case 3:
                    return reserveErpStock(r.clerk, { warehouseId: w.id, lines: asked(), commandId });
                case 4: case 5: case 6: {
                    const amount = some();
                    const held = await prisma.$queryRawUnsafe<{ id: string }[]>(
                        `SELECT "id" FROM "ErpStockReservation" WHERE "tenantId" = $1 AND "warehouseId" = $2 AND "itemId" = ANY($3) AND "quantity" > "consumed" + "released" ORDER BY "createdAt", "id"`, T1, w.id, ids);
                    if (held.length === 0) return null;
                    const reservations = [{ reservationId: held[n % held.length].id, quantity: n % 3 ? null : amount }];
                    return which === 4 ? releaseErpStock(r.clerk, { warehouseId: w.id, reservations, commandId }) : dispatchErpStock(r.clerk, { warehouseId: w.id, reservations, commandId });
                }
                case 7:
                    return dispatchErpStock(r.clerk, { warehouseId: w.id, lines: asked(), commandId });
                case 8:
                    return relocateErpStock(r.clerk, {
                        warehouseId: w.id, commandId,
                        lines: asked().map((l) => ({ ...l, fromBinId: n % 2 ? w.a1 : w.quarantine, toBinId: w.b1, ...(lotted.has(l.itemId) ? { lotCode: `L${n % 3}` } : {}) })),
                    });
                case 9: case 10:
                    return dispatchErpStockTransfer(r.clerk, { fromWarehouseId: w.id, toWarehouseId: houses[(houses.indexOf(w) + 1 + (n % 2)) % 3].id, lines: asked(), commandId });
                case 11: case 12: case 13: {
                    const amount = some();
                    const lines = await prisma.erpStockTransferLine.findMany({
                        where: { ...inTenant, transfer: { status: { not: 'COMPLETED' } } }, orderBy: { id: 'asc' }, take: 200,
                        select: { id: true, transferId: true, transfer: { select: { toWarehouseId: true } } },
                    });
                    if (lines.length === 0) return null;
                    const line = lines[n % lines.length];
                    const to = houses.find((h) => h.id === line.transfer.toWarehouseId) ?? houses[0];
                    return which === 13
                        ? reportMissingStock(r.clerk, { transferId: line.transferId, transferLineId: line.id, quantity: '1', commandId })
                        : receiveErpStockTransfer(r.clerk, line.transferId, { lines: [{ transferLineId: line.id, binId: to.a1, quantity: n % 2 ? null : amount }], commandId });
                }
                case 14: {
                    const e = await prisma.erpStockException.findFirst({ where: { ...inTenant, state: 'OPEN' }, orderBy: { id: 'asc' }, select: { id: true, warehouseId: true, transfer: { select: { fromWarehouseId: true } } } });
                    if (!e) return null;
                    const outcome = (['FOUND', 'RETURNED_TO_SOURCE', 'WRITTEN_OFF'] as const)[n % 3];
                    const house = houses.find((h) => h.id === (outcome === 'RETURNED_TO_SOURCE' ? e.transfer.fromWarehouseId : e.warehouseId)) ?? houses[0];
                    return resolveStockException(r.controller, e.id, { outcome, binId: house.b1, commandId });
                }
                case 15: {
                    const moved = await prisma.erpStockMovement.findMany({
                        where: { tenantId: T1, warehouseId: w.id, kind: { in: ['RECEIPT', 'DISPATCH'] } }, orderBy: { movementNumber: 'desc' }, take: 10, select: { id: true },
                    });
                    return moved.length === 0 ? null : r.undo(moved[n % moved.length].id);
                }
                default:
                    return r.correct({
                        warehouseId: w.id, reasonCode: 'COUNT_DIFFERENCE',
                        lines: [{ itemId: items[n % 2 ? 0 : 2].id, binId: w.a1, direction: n % 3 ? 'IN' : 'OUT', quantity: some() }],
                    });
            }
        };
        const told = async (which: number) => {
            const answer = await reasonOf(act(which));
            reasons.set(answer, (reasons.get(answer) ?? 0) + 1);
        };
        for (let i = 0; i < ACTS / 2; i++) {
            await told(roll(17));
            if (i % 25 === 24) expect(await differences()).toEqual([]);
        }
        for (let i = 0; i < ACTS / 2; i += 4) {
            await Promise.all([roll(17), roll(17), roll(17), roll(17)].map(told));
            if (i % 40 === 36) expect(await differences()).toEqual([]);
        }
        expect(await differences()).toEqual([]);
        for (const i of items) expect((await conserved(i.id)).state).toBe('CONSERVED');
        for (const w of houses) expect(await reconcileWarehouse(r.clerk, w.id)).toMatchObject({ state: 'RECONCILED', different: 0 });
        // Every act happened or was refused by name: no deadlock, no crash, nothing unexplained.
        expect([...reasons.keys()].filter((x) => x !== 'resolved' && !x.startsWith('ERP_'))).toEqual([]);
        expect(reasons.get('resolved') ?? 0).toBeGreaterThan(ACTS / 2);
        const { _max, _count } = await prisma.erpStockMovement.aggregate({ where: { tenantId: T1 }, _max: { movementNumber: true }, _count: true });
        expect(_max.movementNumber).toBe(_count);
    }, 240_000);

    it('ten rounds of crossed orders over the same three items end, all of them', async () => {
        const items = [await r.stock.item(), await r.stock.item(), await r.stock.item()];
        const all = (w: StockWarehouse) => items.map((i) => ({ itemId: i.id, binId: w.a1, quantity: '200' }));
        const [a, b] = [await r.stock.erpWarehouse(all), await r.stock.erpWarehouse(all)];
        const forward = items.map((i) => ({ itemId: i.id, quantity: '1' }));
        const backward = [...forward].reverse();
        const [supply, sale] = [await r.purchase(a.id, backward), await r.salesOrder(a.id, forward)];
        for (let round = 0; round < 10; round++) {
            const answers = await Promise.all([
                dispatchErpStockTransfer(r.clerk, { fromWarehouseId: a.id, toWarehouseId: b.id, lines: forward, commandId: stockCommand() }),
                dispatchErpStockTransfer(r.clerk, { fromWarehouseId: b.id, toWarehouseId: a.id, lines: backward, commandId: stockCommand() }),
                dispatchErpStock(r.clerk, { warehouseId: a.id, lines: backward, commandId: stockCommand() }),
                receiveErpStock(r.clerk, { warehouseId: b.id, lines: forward.map((l) => ({ ...l, binId: b.b1 })), commandId: stockCommand() }),
                ...(round === 0 ? [r.receive(supply, a.b1, '1'), reserveErpSalesOrder(r.clerk, sale.id, { commandId: stockCommand() })] : []),
            ].map(reasonOf));
            expect(new Set(answers)).toEqual(new Set(['resolved']));
        }
        expect(await differences()).toEqual([]);
    }, 60_000);
});

describe('around the one writer', () => {
    it('neither app_user nor the owning client moves a figure or rewrites the journal', async () => {
        const { item, w } = await opened('5');
        await reserveErpStock(r.clerk, { warehouseId: w.id, lines: [{ itemId: item.id, quantity: '1' }], commandId: stockCommand() });
        const digest = () => prisma.$queryRawUnsafe(
            `SELECT (SELECT string_agg(b::text, '|' ORDER BY b."id") FROM "ErpStockBalance" b WHERE b."tenantId" = $1 AND b."itemId" = $2) AS balances,
                    (SELECT string_agg(l::text, '|' ORDER BY l."id") FROM "ErpStockMovementLine" l WHERE l."tenantId" = $1 AND l."itemId" = $2) AS lines`, T1, item.id);
        const before = await digest();
        const attempts = [
            `UPDATE "ErpStockBalance" SET "onHand" = "onHand" + 1 WHERE "tenantId" = $1`,
            `UPDATE "ErpStockBalance" SET "reserved" = 0 WHERE "tenantId" = $1`,
            `INSERT INTO "ErpStockBalance" ("id","tenantId","balanceKey","warehouseId","binId","itemId","onHand","reserved","lastMovementAt") SELECT 'forged-' || "id", "tenantId", "balanceKey" || 'x', "warehouseId", "binId", "itemId", 9, 0, now() FROM "ErpStockBalance" WHERE "tenantId" = $1`,
            `UPDATE "ErpStockReservation" SET "consumed" = "quantity" WHERE "tenantId" = $1`,
            `UPDATE "ErpStockMovement" SET "occurredAt" = now() - interval '1 day' WHERE "tenantId" = $1`,
            `UPDATE "ErpStockMovementLine" SET "onHandDelta" = "onHandDelta" + 1 WHERE "tenantId" = $1`,
            `UPDATE "ErpCostEvent" SET "quantity" = 0 WHERE "tenantId" = $1`,
            `UPDATE "ErpPurchaseOrderLine" SET "receivedQuantity" = 0 WHERE "tenantId" = $1`,
            `UPDATE "ErpStockTransferLine" SET "received" = "sent" WHERE "tenantId" = $1`,
        ];
        for (const sql of attempts) {
            await expect(prisma.$executeRawUnsafe(sql, T1)).rejects.toThrow(/ERP_/);
            await expect(runInTenantContext(r.owner, (db) => db.$executeRawUnsafe(sql, T1))).rejects.toThrow(/ERP_|permission denied/);
        }
        for (const table of ['ErpStockBalance', 'ErpStockMovement', 'ErpStockMovementLine', 'ErpStockReservation', 'ErpCostEvent', 'ErpStockTransfer', 'ErpStockTransferLine', 'ErpStockException', 'ErpStockCorrection', 'ErpStockActivation', 'ErpStockAuthority', 'ErpPurchaseOrder', 'ErpBillMatch', 'ErpSalesOrder', 'ErpDeliveryOutcome']) {
            await expect(runInTenantContext(r.owner, (db) => db.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = $1`, T1))).rejects.toThrow(/permission denied|ERP_/);
        }
        expect(await digest()).toEqual(before);
    });

    it('the balances list, the availability answer and the journal say one number', async () => {
        const { item, w } = await opened('8');
        await relocateErpStock(r.clerk, { warehouseId: w.id, lines: [{ itemId: item.id, fromBinId: w.a1, toBinId: w.quarantine, quantity: '3' }], commandId: stockCommand() });
        const listed = (await listErpStockBalances(r.clerk, { itemId: item.id })).items;
        expect(listed.reduce((sum, b) => sum + Number(b.onHand), 0)).toBe(8);
        // What stands in quarantine is on hand and never free.
        expect(await at(item.id)).toBe('8/5/0');
    });
});

/** Last: it takes the workspace away. */
describe('when the workspace is purged', () => {
    it('keeps the stock record and the orders, and leaves no working figure, name or master record', async () => {
        const models = await prisma.$queryRawUnsafe<{ table: string }[]>(
            `SELECT c.table_name AS "table" FROM information_schema.columns c WHERE c.table_schema = 'public' AND c.column_name = 'tenantId'
                AND c.table_name ~ '^Erp(Stock|Purchas|BillMatch|SalesOrder|Outlet|DeliveryOutcome|Warehouse|Bin|Item|CostEvent|Reorder|SupplierItemTerm|Unit)' ORDER BY 1`);
        const counts = async () => Object.fromEntries(await Promise.all(models.map(async ({ table }) =>
            [table, (await prisma.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "${table}" WHERE "tenantId" = $1`, T1))[0].n] as const)));
        const before = await counts();
        await prisma.tenant.update({ where: { id: T1 }, data: { deletedAt: new Date() } });
        const [purged] = await purgeSoftDeletedTenants({ tenantId: T1 });
        expect(purged.tenantId).toBe(T1);
        const after = await counts();
        for (const { table } of models) {
            expect([table, after[table]]).toEqual([table, TENANT_PURGE_RETAINED.has(table) ? before[table] : 0]);
        }
        expect(before.ErpStockMovementLine).toBeGreaterThan(400);
        expect(before.ErpStockBalance).toBeGreaterThan(0);
        // The other workspaces lose nothing by it.
        expect(await prisma.tenant.count({ where: { id: { in: [world.T2, world.T3] }, deletedAt: null } })).toBe(2);
    }, 120_000);
});
