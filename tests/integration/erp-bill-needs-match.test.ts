/**
 * P25.3f — A BILL IS MATCHED WHEN ITS SUPPLIER HAS AN OPEN ORDER (Inflect
 * Business), against the real database with row-level security live.
 *
 * What the part carries: while a supplier has an open order in the bill's
 * currency, a bill with neither a settled match nor a statement that it is
 * not for one does not post, and the refusal names the orders; any other bill
 * posts as before; an order opens before a posting asks or after it, never
 * beside it; a statement is a person's, once per bill, and one about goods
 * nobody ordered waits for a second person; the database holds all of it.
 */
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { stockCommand, stockTables, stockWorld, type StockItemRecord, type StockWarehouse, type StockWorld } from '../helpers/erp-stock-fixture';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { createErpBook, openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { createErpSupplier } from '@/app-layer/usecases/erp/master-records';
import { approveErpSupplierBill, captureErpSupplierBill } from '@/app-layer/usecases/erp/supplier-bills';
import { postErpSupplierBill } from '@/app-layer/usecases/erp/document-posting';
import {
    approveErpPurchaseOrder, cancelErpPurchaseOrder, closeErpPurchaseOrder, createErpPurchaseOrder, submitErpPurchaseOrder, type ErpPurchaseOrderView,
} from '@/app-layer/usecases/erp/purchase-orders';
import { receiveErpPurchaseOrder } from '@/app-layer/usecases/erp/purchase-receipts';
import { readOpenOrdersInTx } from '@/app-layer/usecases/erp/bill-order-needs';
import { decideErpBillMatch, proposeErpBillMatch } from '@/app-layer/usecases/erp/bill-matches';
import { confirmErpBillOrderStatement, getErpBillOrderStatement, stateErpBillNotForOrder } from '@/app-layer/usecases/erp/bill-order-statements';
import { listErpBillsWaitingForOrder } from '@/app-layer/usecases/erp/purchasing-screens';

jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) };
});
jest.mock('@/lib/erp/posting-brake', () => ({ ERP_POSTING_ACTIVE: true }));
jest.mock('@/lib/erp/stock-brake', () => ({ ERP_STOCK_WRITES_ACTIVE: true }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const world = ledgerWorld(prisma, 'erpbn');
const { T1 } = world;
let stock: StockWorld;
let owner: RequestContext;
let controller: RequestContext;
let clerk: RequestContext;
let reader: RequestContext;
let w: StockWarehouse;
let bookId = '';
let item: StockItemRecord;

let seq = 0;
/** A supplier nobody ordered from yet: each test has its own. */
const supplier = async () => (await createErpSupplier(clerk, { legalName: `Synthetic Supplier ${++seq} EOOD`, countryCode: 'BG' })).id;

/** An approved, unposted bill for 25.00 without VAT: ten units at 2.50. */
async function bill(supplierId: string) {
    const number = String(6_000_000 + ++seq);
    const bytes = Buffer.from(`NUMBER: ${number} @9900\nCURRENCY: EUR @9900`, 'utf8');
    const { bill: captured } = await captureErpSupplierBill(clerk, { bookId, supplierId, commandId: stockCommand(), mimeType: 'text/plain', bytes });
    return approveErpSupplierBill(controller, captured.id, {
        expectedVersion: captured.version, billNumber: number, documentDay: '2026-02-10', dueDay: '2026-03-12', currency: 'EUR',
        lines: [{ vatRateBp: 2000, net: '25.00' }], total: '30.00', iban: null, expenseAccountCode: '602', acknowledgedFlags: captured.captureFlags,
    });
}
type Bill = Awaited<ReturnType<typeof bill>>;

async function submitted(supplierId: string, quantity = '10', currency = 'EUR') {
    const { order } = await createErpPurchaseOrder(clerk, {
        supplierId, warehouseId: w.id, currency, expectedDay: '2026-04-15', lines: [{ itemId: item.id, quantity, unitPrice: '2.50' }], commandId: stockCommand(),
    });
    return submitErpPurchaseOrder(clerk, order.id, { expectedVersion: order.version, approverUserId: world.user.owner });
}
const approve = (o: ErpPurchaseOrderView) => approveErpPurchaseOrder(owner, o.id, { expectedVersion: o.version, expectedContentHash: o.contentHash! });
const ordered = async (supplierId: string, quantity = '10', currency = 'EUR') => approve(await submitted(supplierId, quantity, currency));
const receive = (o: ErpPurchaseOrderView, quantity: string) =>
    receiveErpPurchaseOrder(clerk, o.id, { lines: [{ orderLineId: o.lines[0].id, binId: w.a1, quantity }], commandId: stockCommand() });
const versionOf = async (o: ErpPurchaseOrderView) => (await prisma.erpPurchaseOrder.findUniqueOrThrow({ where: { id: o.id } })).version;
const close = async (o: ErpPurchaseOrderView) => closeErpPurchaseOrder(clerk, o.id, { expectedVersion: await versionOf(o), closeCode: 'SUPPLIER_SHORT' });

const match = async (o: ErpPurchaseOrderView, b: Bill, quantity: string, net: string, expectedRevision = 0) =>
    (await proposeErpBillMatch(clerk, {
        billId: b.id, purchaseOrderId: o.id, expectedRevision, lines: [{ purchaseOrderLineId: o.lines[0].id, quantity, net }], commandId: stockCommand(),
    })).match;
const post = async (b: Bill) => {
    const { version } = await prisma.erpSupplierBill.findUniqueOrThrow({ where: { id: b.id } });
    return postErpSupplierBill(clerk, b.id, { expectedVersion: version, payableAccount: '401', vatAccount: '4531' });
};
const posts = (b: Bill) => reasonOf(post(b));
const state = (b: Bill, reasonCode = 'SERVICE', over: { note?: string; commandId?: string } = {}, ctx = clerk) =>
    stateErpBillNotForOrder(ctx, b.id, { reasonCode, commandId: stockCommand(), ...over });
const waitingFor = async (b: Bill, ctx = clerk) => (await listErpBillsWaitingForOrder(ctx)).items.find((x) => x.id === b.id);
const NEEDS = 'ERP_BILL_NEEDS_MATCH';

beforeAll(async () => {
    await world.setUp();
    stock = await stockWorld(prisma, world);
    [owner, controller, clerk, reader] = await Promise.all((['owner', 'controller', 'clerk', 'reader'] as const).map((p) => world.ctxOf(T1, p)));
    w = await stock.erpWarehouse();
    item = await stock.item();
    bookId = (await createErpBook(clerk, { code: 'NEEDS', entityLabel: 'Synthetic Ltd', taxpayerId: '123456781', openingPeriod: '2026-01' })).id;
    await openErpFiscalPeriod(clerk, bookId, { periodCode: '2026-02' });
    const account = (code: string, nature: 'DEBIT' | 'CREDIT', extra: Record<string, unknown> = {}) =>
        createErpAccount(clerk, bookId, { code, label: `Account ${code}`, nature, kind: 'POSTING', effectiveFrom: '2026-01-01', ...extra });
    await account('401', 'CREDIT', { controlKind: 'PAYABLE' });
    await account('4531', 'DEBIT', { controlKind: 'VAT' });
    await account('602', 'DEBIT');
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

describe('release gate', () => {
    test('a supplier without an open order changes nothing: its bill posts, whatever else is ordered', async () => {
        const [rent, goods] = [await supplier(), await supplier()];
        await ordered(goods);
        const b = await bill(rent);
        expect(await waitingFor(b)).toBeUndefined();
        expect((await post(b)).bill.journalId).not.toBeNull();
    });

    test('a bill of a supplier with an open order posts nothing until it is matched, and the refusal names the orders', async () => {
        const s = await supplier();
        const [first, second] = [await ordered(s), await ordered(s)];
        await receive(first, '10');
        const b = await bill(s);
        const before = await prisma.erpJournal.count({ where: { tenantId: T1 } });
        await expect(post(b)).rejects.toMatchObject({
            status: 409,
            message: `Open purchase orders of this supplier: ${first.orderLabel}, ${second.orderLabel}. Compare the bill with an order, or state that it is not for goods on an order, before it is posted.`,
            details: { reason: NEEDS, billId: b.id, orderCount: 2, waitsFor: 'MATCH_OR_STATE', orders: [{ id: first.id, label: first.orderLabel }, { id: second.id, label: second.orderLabel }] },
        });
        expect(await prisma.erpJournal.count({ where: { tenantId: T1 } })).toBe(before);
        expect(await prisma.erpSourceEvent.count({ where: { tenantId: T1, sourceId: b.id } })).toBe(0);
        expect(await waitingFor(b)).toMatchObject({
            need: 'MATCH_OR_STATE', orderCount: 2, statement: null, can: { compare: true, state: true, confirm: false },
            orders: [{ id: first.id, reasons: ['UNBILLED'] }, { id: second.id, reasons: ['EXPECTED'] }],
        });
        expect((await waitingFor(b, reader))?.can).toEqual({ compare: false, state: false, confirm: false });

        expect((await match(first, b, '10', '25.00')).state).toBe('MATCHED');
        expect(await waitingFor(b)).toBeUndefined();
        expect((await post(b)).bill.journalId).not.toBeNull();
    });

    test('each settled match lets it post; a held or disputed one still holds it, as before', async () => {
        const s = await supplier();
        const o = await ordered(s, '100');
        await receive(o, '19');
        await prisma.erpPurchasingPolicy.create({ data: { tenantId: T1, amountToleranceMinor: 100, priceToleranceBp: 300 } });
        try {
            const near = await bill(s);
            // 25.00 asked for 9.8 units' worth: within three percent and one euro of the order's price.
            expect((await match(o, near, '9.8', '25.00')).state).toBe('WITHIN_TOLERANCE');
            expect(await posts(near)).toBe('resolved');
        } finally {
            await prisma.erpPurchasingPolicy.deleteMany({ where: { tenantId: T1 } });
        }
        const b = await bill(s);
        const held = await match(o, b, '10', '25.00');
        expect(held.state).toBe('BLOCKED');
        expect(await posts(b)).toBe('ERP_BILL_MATCH_HOLDS');
        const disputed = await decideErpBillMatch(owner, held.id, { expectedVersion: held.version, decision: 'DISPUTE', reviewCode: 'QUANTITY_WRONG' });
        expect(await posts(b)).toBe('ERP_BILL_MATCH_HOLDS');
        await decideErpBillMatch(owner, held.id, { expectedVersion: disputed.version, decision: 'ACCEPT', reviewCode: 'QUANTITY_AGREED' });
        expect(await posts(b)).toBe('resolved');
    });
});

describe('what an open order is', () => {
    test('a draft, submitted or cancelled order, or one in another currency, asks for nothing', async () => {
        const s = await supplier();
        const o = await submitted(s);
        expect(await posts(await bill(s))).toBe('resolved');
        const approved = await approve(o);
        const b = await bill(s);
        expect(await posts(b)).toBe(NEEDS);
        await cancelErpPurchaseOrder(clerk, o.id, { expectedVersion: approved.version, cancelCode: 'NOT_NEEDED' });
        expect(await posts(b)).toBe('resolved');
        await ordered(s, '10', 'USD');
        expect(await posts(await bill(s))).toBe('resolved');
    });

    test('a closed order is open only for what was received and not billed', async () => {
        const s = await supplier();
        const [never, partly] = [await ordered(s), await ordered(s, '20')];
        await close(never);
        await receive(partly, '10');
        await close(partly);
        const [b, later] = [await bill(s), await bill(s)];
        expect((await waitingFor(b))?.orders).toMatchObject([{ id: partly.id, status: 'CLOSED', reasons: ['UNBILLED'] }]);
        expect(await posts(b)).toBe(NEEDS);
        await match(partly, b, '10', '25.00');
        // The delivery is billed by the match, before the bill is posted.
        expect(await posts(later)).toBe('resolved');
        expect(await posts(b)).toBe('resolved');
    });

    test('a partly billed order stays open, and a held match bills nothing', async () => {
        const s = await supplier();
        const o = await ordered(s, '20');
        await receive(o, '20');
        const [b, next] = [await bill(s), await bill(s)];
        await match(o, b, '10', '25.00');
        expect(await posts(b)).toBe('resolved');
        expect(await posts(next)).toBe(NEEDS);
        const held = await match(o, next, '11', '25.00');
        expect(held.state).toBe('BLOCKED');
        const third = await bill(s);
        expect((await waitingFor(third))?.orders).toMatchObject([{ id: o.id, status: 'RECEIVED', reasons: ['UNBILLED'] }]);
    });

    test('one read answers several suppliers, by currency: at most ten orders are named, oldest first, and all are counted', async () => {
        const [many, other, none] = [await supplier(), await supplier(), await supplier()];
        const orders: ErpPurchaseOrderView[] = [];
        for (let i = 0; i < 11; i += 1) orders.push(await ordered(many));
        const [dollars, single] = [await ordered(many, '10', 'USD'), await ordered(other)];
        const openFor = await runInTenantContext(clerk, (db) => readOpenOrdersInTx(db, clerk, [many, other, none, many]));
        expect(openFor(many, 'EUR').total).toBe(11);
        expect(openFor(many, 'EUR').orders.map((o) => o.id)).toEqual(orders.slice(0, 10).map((o) => o.id));
        expect(openFor(many, 'USD')).toMatchObject({ total: 1, orders: [{ id: dollars.id, reasons: ['EXPECTED'] }] });
        expect(openFor(other, 'EUR')).toMatchObject({ total: 1, orders: [{ id: single.id }] });
        expect([openFor(none, 'EUR').total, openFor(other, 'USD').total, openFor(many, null).total]).toEqual([0, 0, 0]);
    });
});

describe('an order opening while a bill posts', () => {
    /** Whether `act` waits for the supplier's lock while `held` keeps it; then both run on. */
    async function waitsBehind(supplierId: string, act: () => Promise<unknown>, held: (tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0]) => Promise<unknown>) {
        let running: Promise<string> = Promise.resolve('');
        await prisma.$transaction(async (tx) => {
            await held(tx);
            running = reasonOf(act());
            const deadline = Date.now() + 20_000;
            for (;;) {
                const [{ n }] = await prisma.$queryRawUnsafe<{ n: number }[]>(
                    `SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND objid = (hashtext($1)::bigint & 4294967295)::oid`,
                    `erp-supplier-orders:${T1}:${supplierId}`,
                );
                if (n > 0) break;
                if (Date.now() > deadline) throw new Error('nothing waited for the supplier');
                await new Promise((r) => setTimeout(r, 50));
            }
        }, { timeout: 60_000 });
        return running;
    }

    test('an approval that came first is seen by the posting that waited for it', async () => {
        const s = await supplier();
        const [o, b] = [await submitted(s), await bill(s)];
        const outcome = await waitsBehind(s, () => post(b), (tx) => tx.erpPurchaseOrder.update({
            where: { id: o.id }, data: { status: 'APPROVED', approvedByUserId: world.user.owner, approvedAt: new Date(), version: { increment: 1 } },
        }));
        expect(outcome).toBe(NEEDS);
        expect(await prisma.erpSourceEvent.count({ where: { tenantId: T1, sourceId: b.id } })).toBe(0);
    });

    test('an approval waits for a posting that is being decided, and changes nothing about it', async () => {
        const s = await supplier();
        const o = await submitted(s);
        const outcome = await waitsBehind(s, () => approve(o), (tx) => tx.$executeRawUnsafe('SELECT erp_lock_supplier_orders($1, $2)', T1, s));
        expect(outcome).toBe('resolved');
        expect(await posts(await bill(s))).toBe(NEEDS);
    });

    test('a posting repeated after an order opened answers with the one it made', async () => {
        const s = await supplier();
        const b = await bill(s);
        const first = await post(b);
        await ordered(s);
        const again = await postErpSupplierBill(clerk, b.id, { expectedVersion: first.bill.version, payableAccount: '401', vatAccount: '4531' });
        expect(again).toMatchObject({ replayed: true, bill: { journalId: first.bill.journalId } });
    });
});

describe('not for goods on an order', () => {
    const open = async () => {
        const s = await supplier();
        return { s, o: await ordered(s), b: await bill(s) };
    };

    test('a service or rent is said by one person, once, and the bill posts', async () => {
        const { b } = await open();
        const commandId = stockCommand();
        const raced = await Promise.all([1, 2, 3].map(() => state(b, 'RENT_OR_UTILITIES', { commandId })));
        expect(new Set(raced.map((r) => r.statement.id)).size).toBe(1);
        expect(raced.filter((r) => !r.replayed)).toHaveLength(1);
        expect(raced[0].statement).toMatchObject({ reasonCode: 'RENT_OR_UTILITIES', note: null, stands: true, statedByUserId: world.user.clerk, version: 1 });
        expect(await reasonOf(state(b, 'SERVICE', { commandId }))).toBe('ERP_BILL_STATEMENT_COMMAND_REUSED');
        expect(await reasonOf(state(b, 'SERVICE'))).toBe('ERP_BILL_STATEMENT_EXISTS');
        expect(await waitingFor(b)).toBeUndefined();
        expect(await reasonOf(confirmErpBillOrderStatement(owner, b.id, { expectedVersion: 1 }))).toBe('ERP_BILL_STATEMENT_STATE');
        expect(await posts(b)).toBe('resolved');
        const row = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: T1, action: 'ERP_BILL_ORDER_STATED', entityId: raced[0].statement.id } });
        expect(row.detailsJson).toMatchObject({ billId: b.id, reasonCode: 'RENT_OR_UTILITIES', needsSecondPerson: false });
    });

    test('goods nobody ordered, and anything else, wait for a second person who may accept a mismatch', async () => {
        const { b } = await open();
        const words = 'Подмяна на счупен рафт, взет от магазина';
        const { statement } = await state(b, 'OTHER', { note: words }, controller);
        expect(statement).toMatchObject({ note: words, stands: false });
        await expect(post(b)).rejects.toMatchObject({ details: { reason: NEEDS, waitsFor: 'CONFIRM' } });
        expect(await waitingFor(b, owner)).toMatchObject({ need: 'CONFIRM', statement: { reasonCode: 'OTHER', note: words, version: 1 }, can: { state: false, confirm: true } });
        expect((await waitingFor(b, controller))?.can.confirm).toBe(false);
        expect((await waitingFor(b, reader))?.statement?.note).toBeNull();

        expect(await reasonOf(confirmErpBillOrderStatement(controller, b.id, { expectedVersion: 1 }))).toBe('ERP_BILL_STATEMENT_SECOND_PERSON');
        expect(await reasonOf(confirmErpBillOrderStatement(clerk, b.id, { expectedVersion: 1 }))).toBe('ERP_INVENTORY_APPROVE_REQUIRED');
        expect(await reasonOf(confirmErpBillOrderStatement(owner, b.id, { expectedVersion: 7 }))).toBe('ERP_STALE_VERSION');
        expect(await confirmErpBillOrderStatement(owner, b.id, { expectedVersion: 1 })).toMatchObject({ stands: true, version: 2, confirmedByUserId: world.user.owner });
        expect(await posts(b)).toBe('resolved');

        // The words are encrypted, and no audit row carries them.
        const [stored] = await prisma.$queryRawUnsafe<{ orderStatementNote: string }[]>('SELECT "orderStatementNote" FROM "ErpBillOrderStatement" WHERE "id" = $1', statement.id);
        expect(stored.orderStatementNote).toMatch(/^v[12]:/);
        const rows = await prisma.auditLog.findMany({ where: { tenantId: T1, entityId: statement.id } });
        expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(['ERP_BILL_ORDER_STATED', 'ERP_BILL_ORDER_STATEMENT_CONFIRMED']));
        expect(JSON.stringify(rows)).not.toContain('рафт');
    });

    test('it takes a person who may post the bill, a listed reason, and a note only for the last one', async () => {
        const { b } = await open();
        expect(await reasonOf(state(b, 'SERVICE', {}, reader))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
        for (const over of [{ apiKeyId: 'key-1' }, { agentId: 'agent-1' }, { actorType: 'JOB' as const }]) {
            expect(await reasonOf(state(b, 'SERVICE', {}, { ...clerk, ...over }))).toBe('ERP_PERSON_REQUIRED');
            expect(await reasonOf(confirmErpBillOrderStatement({ ...owner, ...over }, b.id, { expectedVersion: 1 }))).toBe('ERP_PERSON_REQUIRED');
        }
        for (const [code, note] of [['CONSULTING', undefined], ['OTHER', undefined], ['OTHER', '  '], ['OTHER', 'a'.repeat(501)], ['SERVICE', 'words']] as const) {
            expect(await reasonOf(state(b, code, { note }))).toBe('ERP_FIELD_INVALID');
        }
        expect(await reasonOf(confirmErpBillOrderStatement(owner, b.id, { expectedVersion: 1 }))).toBe('status-404');
        expect(await getErpBillOrderStatement(reader, b.id)).toMatchObject({ statement: null, openOrders: { total: 1 } });
    });

    test('a compared bill takes none, and a bill compared after one is decided by its match', async () => {
        const { o, b, s } = await open();
        const held = await match(o, b, '10', '25.00');
        expect(await reasonOf(state(b))).toBe('ERP_BILL_STATEMENT_MATCHED');
        expect(held.state).toBe('BLOCKED');

        const other = await bill(s);
        await state(other, 'GOODS_NOT_ORDERED');
        await match(o, other, '10', '25.00');
        expect(await reasonOf(confirmErpBillOrderStatement(owner, other.id, { expectedVersion: 1 }))).toBe('ERP_BILL_STATEMENT_MATCHED');
        const service = await bill(s);
        await state(service);
        await match(o, service, '10', '25.00');
        expect(await posts(service)).toBe('ERP_BILL_MATCH_HOLDS');
    });

    test('a bill not approved, or posted already, takes none', async () => {
        const s = await supplier();
        const { bill: captured } = await captureErpSupplierBill(clerk, { bookId, supplierId: s, commandId: stockCommand(), mimeType: 'text/plain', bytes: Buffer.from(`NUMBER: ${++seq}`) });
        expect(await reasonOf(stateErpBillNotForOrder(clerk, captured.id, { reasonCode: 'SERVICE', commandId: stockCommand() }))).toBe('ERP_BILL_STATE');
        const b = await bill(s);
        await post(b);
        expect(await reasonOf(state(b))).toBe('ERP_BILL_POSTED');
    });
});

describe('what the database refuses', () => {
    test('a journal for a bill that needs a match, stamped or written by hand', async () => {
        const s = await supplier();
        const done = await bill(s);
        const { bill: posted } = await post(done);
        await ordered(s);
        const b = await bill(s);
        await expect(prisma.erpSupplierBill.update({ where: { id: b.id }, data: { journalId: posted.journalId, version: { increment: 1 } } })).rejects.toThrow(/ERP_BILL_NEEDS_MATCH/);
        const { id: _id, payloadJson, ...event } = (await prisma.erpSourceEvent.findFirstOrThrow({ where: { tenantId: T1, sourceId: done.id } })) as Record<string, unknown>;
        await expect(
            prisma.erpSourceEvent.create({ data: { ...event, ...(payloadJson ? { payloadJson } : {}), eventId: randomUUID(), sourceId: b.id } as never }),
        ).rejects.toThrow(/ERP_BILL_NEEDS_MATCH/);
        // An unconfirmed statement about unordered goods is not enough either.
        await state(b, 'GOODS_NOT_ORDERED');
        await expect(prisma.erpSupplierBill.update({ where: { id: b.id }, data: { journalId: posted.journalId, version: { increment: 1 } } })).rejects.toThrow(/ERP_BILL_NEEDS_MATCH/);
    });

    test('a statement confirmed by its author, changed, undone or written confirmed', async () => {
        const s = await supplier();
        await ordered(s);
        const [b, free] = [await bill(s), await bill(s)];
        const { statement } = await state(b, 'GOODS_NOT_ORDERED');
        const change = (data: Record<string, unknown>) => prisma.erpBillOrderStatement.update({ where: { id: statement.id }, data });
        const refused = (act: Promise<unknown>) => expect(act).rejects.toThrow(/ERP_BILL_STATEMENT_FIXED|ErpBillOrderStatement_/);
        const byOwner = { confirmedByUserId: world.user.owner, confirmedAt: new Date(), version: 2 };
        await refused(change({ ...byOwner, confirmedByUserId: world.user.clerk }));
        await refused(change({ ...byOwner, version: 5 }));
        await refused(change({ reasonCode: 'SERVICE', version: 2 }));
        await refused(change({ ...byOwner, statedByUserId: world.user.controller }));
        await change(byOwner);
        await refused(change({ confirmedByUserId: null, confirmedAt: null, version: 3 }));
        const row = { tenantId: T1, billId: free.id, statedByUserId: world.user.clerk, commandId: stockCommand(), commandHash: 'a'.repeat(64) };
        await refused(prisma.erpBillOrderStatement.create({ data: { ...row, reasonCode: 'GOODS_NOT_ORDERED', ...byOwner, version: 1 } }));
        await refused(prisma.erpBillOrderStatement.create({ data: { ...row, reasonCode: 'OTHER' } }));
        await refused(prisma.erpBillOrderStatement.create({ data: { ...row, reasonCode: 'NOT_A_CODE' } }));
        await expect(runInTenantContext(clerk, (db) => db.erpBillOrderStatement.deleteMany({ where: { id: statement.id } }))).rejects.toThrow(/permission denied/);
    });
});

describe('who reaches it', () => {
    test('another workspace, and one without ERP, reach nothing', async () => {
        const s = await supplier();
        await ordered(s);
        const b = await bill(s);
        const { statement } = await state(b);
        const elsewhere = await world.ctxOf(world.T2, 'owner2');
        expect(await reasonOf(getErpBillOrderStatement(elsewhere, b.id))).toBe('status-404');
        expect(await reasonOf(confirmErpBillOrderStatement(elsewhere, b.id, { expectedVersion: 1 }))).toBe('status-404');
        expect(await reasonOf(state(b, 'SERVICE', {}, elsewhere))).toMatch(/^(status-404|ERP_BILL_STATE)$/);
        expect((await listErpBillsWaitingForOrder(elsewhere)).items).toEqual([]);
        expect(await runInTenantContext(elsewhere, (db) => db.erpBillOrderStatement.count({ where: { id: statement.id } }))).toBe(0);
        const off = await world.ctxOf(world.T3, 'owner3');
        expect(await reasonOf(listErpBillsWaitingForOrder(off))).toBe('MODULE_NOT_GRANTED');
        expect(await reasonOf(state(b, 'SERVICE', {}, off))).toBe('MODULE_NOT_GRANTED');
    });
});
