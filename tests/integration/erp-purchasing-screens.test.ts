/**
 * P25.3d1 — WHAT THE PURCHASING SCREENS READ (Inflect Business), against the
 * real database with row-level security live.
 *
 * What the part carries: every act a screen offers is one the usecase takes
 * from that person at that moment, and an act it leaves out is refused; the
 * names, the approver and the figures come with the record; the bills offered
 * for matching are exactly those a match can be proposed for; and a reader
 * without the key, another workspace and one without ERP read nothing.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { stockCommand, stockTables, stockWorld, type StockItemRecord, type StockWarehouse, type StockWorld } from '../helpers/erp-stock-fixture';
import type { RequestContext } from '@/app-layer/types';
import { createErpBook, openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { addErpTaxRegistration, createErpSupplier } from '@/app-layer/usecases/erp/master-records';
import { approveErpSupplierBill, captureErpSupplierBill } from '@/app-layer/usecases/erp/supplier-bills';
import { postErpSupplierBill } from '@/app-layer/usecases/erp/document-posting';
import { approveErpPurchaseOrder, createErpPurchaseOrder, submitErpPurchaseOrder } from '@/app-layer/usecases/erp/purchase-orders';
import { receiveErpPurchaseOrder } from '@/app-layer/usecases/erp/purchase-receipts';
import { decideErpBillMatch, proposeErpBillMatch } from '@/app-layer/usecases/erp/bill-matches';
import { stateErpBillNotForOrder } from '@/app-layer/usecases/erp/bill-order-statements';
import {
    getErpBillMatchForDesk, getErpPurchaseOrderForDesk, listErpBillMatchesNamed, listErpBillsToMatch, listErpPurchaseOrdersNamed, readErpPurchasingDesk,
} from '@/app-layer/usecases/erp/purchasing-screens';

jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) };
});
jest.mock('@/lib/erp/posting-brake', () => ({ ERP_POSTING_ACTIVE: true }));
jest.mock('@/lib/erp/stock-brake', () => ({ ERP_STOCK_WRITES_ACTIVE: true }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const world = ledgerWorld(prisma, 'erpps');
const { T1 } = world;
let stock: StockWorld;
let owner: RequestContext;
let controller: RequestContext;
let clerk: RequestContext;
let reader: RequestContext;
let w: StockWarehouse;
let bookId = '';
let supplierId = '';
let item: StockItemRecord;
let billSeq = 0;

/** An approved, unposted bill for ten units at 2.50 without VAT. */
async function bill() {
    const number = String(8_000_000 + ++billSeq);
    const bytes = Buffer.from(`NUMBER: ${number} @9900\nCURRENCY: EUR @9900`, 'utf8');
    const { bill: captured } = await captureErpSupplierBill(clerk, { bookId, supplierId, commandId: stockCommand(), mimeType: 'text/plain', bytes });
    return approveErpSupplierBill(controller, captured.id, {
        expectedVersion: captured.version, billNumber: number, documentDay: '2026-02-10', dueDay: '2026-03-12', currency: 'EUR',
        lines: [{ vatRateBp: 2000, net: '25.00' }], total: '30.00', iban: null, expenseAccountCode: '602', acknowledgedFlags: captured.captureFlags,
    });
}

const draft = async (warehouseId = w.id) => (await createErpPurchaseOrder(clerk, {
    supplierId, warehouseId, expectedDay: '2026-04-15', lines: [{ itemId: item.id, quantity: '10', unitPrice: '2.50' }], commandId: stockCommand(),
})).order;
async function approved(warehouseId = w.id) {
    const order = await draft(warehouseId);
    const sent = await submitErpPurchaseOrder(clerk, order.id, { expectedVersion: order.version, approverUserId: world.user.owner });
    return approveErpPurchaseOrder(owner, order.id, { expectedVersion: sent.version, expectedContentHash: sent.contentHash! });
}
/** The acts the order's sheet offers this person. */
const offers = async (ctx: RequestContext, orderId: string) =>
    Object.entries((await getErpPurchaseOrderForDesk(ctx, orderId)).can).filter(([, may]) => may).map(([name]) => name).sort();

beforeAll(async () => {
    await world.setUp();
    stock = await stockWorld(prisma, world);
    [owner, controller, clerk, reader] = await Promise.all((['owner', 'controller', 'clerk', 'reader'] as const).map((p) => world.ctxOf(T1, p)));
    w = await stock.erpWarehouse();
    item = await stock.item();
    bookId = (await createErpBook(clerk, { code: 'SCREEN', entityLabel: 'Synthetic Ltd', taxpayerId: '123456781', openingPeriod: '2026-01' })).id;
    await openErpFiscalPeriod(clerk, bookId, { periodCode: '2026-02' });
    const account = (code: string, nature: 'DEBIT' | 'CREDIT', extra: Record<string, unknown> = {}) =>
        createErpAccount(clerk, bookId, { code, label: `Account ${code}`, nature, kind: 'POSTING', effectiveFrom: '2026-01-01', ...extra });
    await account('401', 'CREDIT', { controlKind: 'PAYABLE' });
    await account('4531', 'DEBIT', { controlKind: 'VAT' });
    await account('602', 'DEBIT');
    supplierId = (await createErpSupplier(clerk, { legalName: 'Synthetic Supplies EOOD', countryCode: 'BG' })).id;
    await addErpTaxRegistration(clerk, { supplierId }, { registrationKind: 'VAT', countryCode: 'BG', registrationNumber: '123456789', validFrom: '2026-01-01' });
});

afterAll(async () => {
    const files = await prisma.erpSupplierBill.findMany({ where: { tenantId: { in: world.tenants } }, select: { fileRecordId: true } });
    await world.tearDown([
        (q) => prisma.erpBillMatch.deleteMany(q),
        (q) => prisma.erpBillOrderStatement.deleteMany(q),
        (q) => prisma.erpOpenItem.deleteMany(q),
        (q) => prisma.erpSourceEvent.deleteMany(q),
        (q) => prisma.erpJournalLine.deleteMany(q),
        (q) => prisma.erpJournal.deleteMany(q),
        (q) => prisma.erpSupplierBill.deleteMany(q),
        () => prisma.fileRecord.deleteMany({ where: { id: { in: files.map((f) => f.fileRecordId) } } }),
        ...stockTables(prisma).slice(0, 5),
        (q) => prisma.erpPurchaseOrder.deleteMany(q),
        (q) => prisma.erpPurchasingPolicy.deleteMany(q),
        ...stockTables(prisma).slice(5),
        (q) => prisma.erpAccount.deleteMany(q),
        (q) => prisma.task.deleteMany(q),
    ]);
    await prisma.$disconnect();
});

describe('what an order offers, step by step', () => {
    test('each person sees the acts the usecases take from them, and whom it waits for', async () => {
        const order = await draft();
        expect(await offers(clerk, order.id)).toEqual(['cancel', 'edit', 'submit']);
        expect(await offers(reader, order.id)).toEqual([]);

        const sent = await submitErpPurchaseOrder(clerk, order.id, { expectedVersion: order.version, approverUserId: world.user.owner });
        const seen = await getErpPurchaseOrderForDesk(owner, order.id);
        expect(seen).toMatchObject({
            approverUserId: world.user.owner, stockBlock: null, supplier: { legalName: 'Synthetic Supplies EOOD' }, warehouse: { id: w.id },
            lines: [{ item: { sku: item.sku }, keptQuantity: '0', remainingQuantity: '10' }],
        });
        expect(await offers(owner, order.id)).toEqual(expect.arrayContaining(['approve', 'sendBack']));
        expect(await offers(clerk, order.id)).not.toContain('approve');
        expect(await reasonOf(approveErpPurchaseOrder(clerk, order.id, { expectedVersion: sent.version, expectedContentHash: sent.contentHash! }))).not.toBe('resolved');

        await approveErpPurchaseOrder(owner, order.id, { expectedVersion: sent.version, expectedContentHash: sent.contentHash! });
        expect(await offers(clerk, order.id)).toEqual(['cancel', 'close', 'receive']);
        expect((await getErpPurchaseOrderForDesk(owner, order.id)).approverUserId).toBeNull();

        await receiveErpPurchaseOrder(clerk, order.id, { lines: [{ orderLineId: order.lines[0].id, binId: w.a1, quantity: '4' }], commandId: stockCommand() });
        // Something came: it is closed now, never cancelled.
        expect(await offers(clerk, order.id)).toEqual(['close', 'receive', 'returnGoods']);
        expect((await getErpPurchaseOrderForDesk(clerk, order.id)).lines[0]).toMatchObject({ receivedQuantity: '4', keptQuantity: '4', remainingQuantity: '6' });
        expect(await offers(reader, order.id)).toEqual([]);
    });

    test('a person who wrote and may approve is not offered their own order', async () => {
        const { order } = await createErpPurchaseOrder(owner, {
            supplierId, warehouseId: w.id, expectedDay: '2026-04-15', lines: [{ itemId: item.id, quantity: '1', unitPrice: '2.50' }], commandId: stockCommand(),
        });
        const sent = await submitErpPurchaseOrder(owner, order.id, { expectedVersion: order.version, approverUserId: world.user.controller });
        expect(await offers(owner, order.id)).not.toContain('approve');
        expect(await reasonOf(approveErpPurchaseOrder(owner, order.id, { expectedVersion: sent.version, expectedContentHash: sent.contentHash! }))).not.toBe('resolved');
        expect(await offers(controller, order.id)).toContain('approve');
    });

    test('goods do not move in a frozen warehouse or one ERP does not write, and the sheet says which', async () => {
        const cold = await stock.erpWarehouse();
        const order = await approved(cold.id);
        expect(await getErpPurchaseOrderForDesk(clerk, order.id)).toMatchObject({ stockBlock: null, can: { receive: true } });
        await prisma.erpWarehouse.update({
            where: { id: cold.id },
            data: { status: 'FROZEN', frozenAt: new Date(), frozenByUserId: world.user.owner, freezeCode: 'STOCK_COUNT', version: { increment: 1 } },
        });
        expect(await getErpPurchaseOrderForDesk(clerk, order.id)).toMatchObject({ stockBlock: 'FROZEN', can: { receive: false } });
        const theirs = await approved((await stock.externalWarehouse()).id);
        expect(await getErpPurchaseOrderForDesk(clerk, theirs.id)).toMatchObject({ stockBlock: 'EXTERNAL', can: { receive: false } });
    });

    test('the list and the desk carry the names the pages show', async () => {
        const order = await draft();
        const page = await listErpPurchaseOrdersNamed(reader, { status: 'DRAFT' });
        expect(page.items.find((o) => o.id === order.id)).toMatchObject({ supplier: { legalName: 'Synthetic Supplies EOOD' }, warehouse: { id: w.id } });
        const desk = await readErpPurchasingDesk(clerk);
        expect(desk.can).toMatchObject({ purchase: true });
        expect((await readErpPurchasingDesk(reader)).can).toEqual({ purchase: false, approve: false, manage: false });
        expect(desk.suppliers.map((s) => s.id)).toContain(supplierId);
        const approvers = desk.approvers.map((p) => p.id);
        expect(approvers).toEqual(expect.arrayContaining([world.user.owner, world.user.controller]));
        expect(approvers).not.toContain(world.user.reader);
    });
});

describe('a bill, from waiting to posted', () => {
    test('is offered until its match is accepted or it is posted, and the match offers what each person may do', async () => {
        const order = await approved();
        await receiveErpPurchaseOrder(clerk, order.id, { lines: [{ orderLineId: order.lines[0].id, binId: w.a1, quantity: '4' }], commandId: stockCommand() });
        const b = await bill();
        const waiting = async () => (await listErpBillsToMatch(clerk)).items.find((x) => x.id === b.id);
        expect(await waiting()).toMatchObject({ billNumber: b.billNumber, netMinor: 2500, currency: 'EUR', dueDay: '2026-03-12', match: null });

        const { match } = await proposeErpBillMatch(clerk, {
            billId: b.id, purchaseOrderId: order.id, expectedRevision: 0, commandId: stockCommand(), lines: [{ purchaseOrderLineId: order.lines[0].id, quantity: '10', net: '25.00' }],
        });
        expect(await waiting()).toMatchObject({ match: { revision: 1, state: 'BLOCKED', purchaseOrderId: order.id } });
        expect(await getErpBillMatchForDesk(clerk, match.id)).toMatchObject({
            posted: false, dueDay: '2026-03-12', supplier: { legalName: 'Synthetic Supplies EOOD' }, lines: [{ item: { sku: item.sku } }],
            can: { accept: false, dispute: false, rematch: true },
        });
        expect((await getErpBillMatchForDesk(owner, match.id)).can).toMatchObject({ accept: true, dispute: true });
        expect((await getErpBillMatchForDesk(reader, match.id)).can).toEqual({ accept: false, dispute: false, rematch: false });
        const listed = async () => (await listErpBillMatchesNamed(reader, { purchaseOrderId: order.id })).items;
        expect(await listed()).toMatchObject([{ id: match.id, billNumber: b.billNumber, orderLabel: order.orderLabel, posted: false }]);

        await decideErpBillMatch(owner, match.id, { expectedVersion: match.version, decision: 'ACCEPT', reviewCode: 'QUANTITY_AGREED' });
        expect(await waiting()).toBeUndefined();
        expect((await getErpBillMatchForDesk(clerk, match.id)).can.rematch).toBe(false);

        const { version } = await prisma.erpSupplierBill.findUniqueOrThrow({ where: { id: b.id } });
        await postErpSupplierBill(clerk, b.id, { expectedVersion: version, payableAccount: '401', vatAccount: '4531' });
        expect(await getErpBillMatchForDesk(owner, match.id)).toMatchObject({ posted: true, can: { accept: false, dispute: false, rematch: false } });
        expect(await listed()).toMatchObject([{ posted: true }]);
    });

    test('a bill posted without a match is not offered either', async () => {
        const b = await bill();
        const offered = async () => (await listErpBillsToMatch(clerk)).items.map((x) => x.id);
        expect(await offered()).toContain(b.id);
        // The supplier has open orders, so somebody says what the bill is for (P25.3f).
        await stateErpBillNotForOrder(clerk, b.id, { reasonCode: 'SERVICE', commandId: stockCommand() });
        await postErpSupplierBill(clerk, b.id, { expectedVersion: b.version, payableAccount: '401', vatAccount: '4531' });
        expect(await offered()).not.toContain(b.id);
    });
});

describe('who reads them', () => {
    test('the bills to match take the buyer’s key, and another workspace reads nothing', async () => {
        const order = await draft();
        expect(await reasonOf(listErpBillsToMatch(reader))).toBe('ERP_INVENTORY_PURCHASING_REQUIRED');
        const elsewhere = await world.ctxOf(world.T2, 'owner2');
        expect(await reasonOf(getErpPurchaseOrderForDesk(elsewhere, order.id))).toBe('status-404');
        expect((await listErpPurchaseOrdersNamed(elsewhere)).items).toEqual([]);
        expect((await listErpBillsToMatch(elsewhere)).items).toEqual([]);
        expect((await readErpPurchasingDesk(elsewhere)).suppliers).toEqual([]);
        const off = await world.ctxOf(world.T3, 'owner3');
        for (const read of [listErpPurchaseOrdersNamed, listErpBillsToMatch, readErpPurchasingDesk]) {
            expect(await reasonOf(read(off))).toBe('MODULE_NOT_GRANTED');
        }
    });
});
