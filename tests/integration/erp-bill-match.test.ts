/**
 * P25.3b — A SUPPLIER BILL AGAINST ITS ORDER AND DELIVERIES (Inflect
 * Business), against the real database with row-level security live.
 *
 * What the part carries: a bill is compared with what was ordered, received
 * and billed before, under the tolerances in force, which it keeps; one
 * delivery is billed once, however many bills name it at once; a blocked or
 * disputed bill does not post, by the usecase or by hand, until a second
 * person accepts it; a dispute is not lifted by matching again; a bill nobody
 * matched posts as before while its supplier has no open order (what an open
 * one asks is `erp-bill-needs-match`); nothing here moves stock; each act takes its key;
 * another workspace and one without ERP reach nothing.
 */
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { stockCommand, stockTables, stockWorld, type StockItemRecord, type StockWarehouse, type StockWorld } from '../helpers/erp-stock-fixture';
import { withSeatsFor } from '../helpers/module-seats';
import type { RequestContext } from '@/app-layer/types';
import { createErpBook, openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { addErpTaxRegistration, createErpSupplier } from '@/app-layer/usecases/erp/master-records';
import { approveErpSupplierBill, captureErpSupplierBill } from '@/app-layer/usecases/erp/supplier-bills';
import { postErpSupplierBill } from '@/app-layer/usecases/erp/document-posting';
import { approveErpPurchaseOrder, createErpPurchaseOrder, submitErpPurchaseOrder, type ErpPurchaseOrderView } from '@/app-layer/usecases/erp/purchase-orders';
import { receiveErpPurchaseOrder } from '@/app-layer/usecases/erp/purchase-receipts';
import {
    decideErpBillMatch, getErpBillMatch, listErpBillMatches, proposeErpBillMatch, type ErpBillMatchInput, type ErpBillMatchView,
} from '@/app-layer/usecases/erp/bill-matches';

jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) };
});
jest.mock('@/lib/erp/posting-brake', () => ({ ERP_POSTING_ACTIVE: true }));
jest.mock('@/lib/erp/stock-brake', () => ({ ERP_STOCK_WRITES_ACTIVE: true }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const world = ledgerWorld(prisma, 'erpbm');
const { T1 } = world;
let stock: StockWorld;
let owner: RequestContext;
let controller: RequestContext;
let clerk: RequestContext;
let w: StockWarehouse;
let bookId = '';
let supplierId = '';
let item: StockItemRecord;

let billSeq = 0;
const money = (minor: number) => (minor / 100).toFixed(2);

/** An approved bill of the supplier for this much without VAT, and not posted. */
async function bill(netMinor: number, supplier = supplierId) {
    const number = String(7_000_000 + ++billSeq);
    const vat = Math.round(netMinor / 5);
    const bytes = Buffer.from([
        'SUPPLIER_VAT: BG123456789 @9800', `NUMBER: ${number} @9900`, 'DATE: 2026-02-10 @9700', 'DUE: 2026-03-12 @9500', 'CURRENCY: EUR @9900',
        `TOTAL_NET: ${money(netMinor)}`, `TOTAL_VAT: ${money(vat)}`, `TOTAL: ${money(netMinor + vat)} @9600`, `LINE: 2000 ${money(netMinor)} @9400`,
    ].join('\n'), 'utf8');
    const { bill: captured } = await captureErpSupplierBill(clerk, { bookId, supplierId: supplier, commandId: stockCommand(), mimeType: 'text/plain', bytes });
    return approveErpSupplierBill(controller, captured.id, {
        expectedVersion: captured.version, billNumber: number, documentDay: '2026-02-10', dueDay: '2026-03-12', currency: 'EUR',
        lines: [{ vatRateBp: 2000, net: money(netMinor) }], total: money(netMinor + vat), iban: null, expenseAccountCode: '602', acknowledgedFlags: captured.captureFlags,
    });
}
type Bill = Awaited<ReturnType<typeof bill>>;

/** An approved order of the item at 2.50, with this much of it received. */
async function ordered(quantity: string, received: string | null, supplier = supplierId): Promise<ErpPurchaseOrderView> {
    const { order } = await createErpPurchaseOrder(clerk, {
        supplierId: supplier, warehouseId: w.id, expectedDay: '2026-04-15', lines: [{ itemId: item.id, quantity, unitPrice: '2.50' }], commandId: stockCommand(),
    });
    const sent = await submitErpPurchaseOrder(clerk, order.id, { expectedVersion: order.version, approverUserId: world.user.owner });
    const approved = await approveErpPurchaseOrder(owner, order.id, { expectedVersion: sent.version, expectedContentHash: sent.contentHash! });
    if (received !== null) await receive(approved, received);
    return approved;
}
const receive = (order: ErpPurchaseOrderView, quantity: string) =>
    receiveErpPurchaseOrder(clerk, order.id, { lines: [{ orderLineId: order.lines[0].id, binId: w.a1, quantity }], commandId: stockCommand() });

const asks = (order: ErpPurchaseOrderView, b: Bill, quantity: string, net: string, over: Partial<ErpBillMatchInput> = {}): ErpBillMatchInput => ({
    billId: b.id, purchaseOrderId: order.id, expectedRevision: 0, lines: [{ purchaseOrderLineId: order.lines[0].id, quantity, net }], commandId: stockCommand(), ...over,
});
const match = async (input: ErpBillMatchInput, ctx = clerk) => (await proposeErpBillMatch(ctx, input)).match;
const post = async (b: Bill, ctx = clerk) => {
    const { version } = await prisma.erpSupplierBill.findUniqueOrThrow({ where: { id: b.id } });
    return postErpSupplierBill(ctx, b.id, { expectedVersion: version, payableAccount: '401', vatAccount: '4531' });
};
const decide = (m: ErpBillMatchView, decision: 'ACCEPT' | 'DISPUTE', ctx = owner, reviewCode = decision === 'ACCEPT' ? 'QUANTITY_AGREED' : 'QUANTITY_WRONG') =>
    decideErpBillMatch(ctx, m.id, { expectedVersion: m.version, decision, reviewCode });
const policy = (data: { quantityToleranceBp?: number; priceToleranceBp?: number; amountToleranceMinor?: number }) =>
    prisma.erpPurchasingPolicy.create({ data: { tenantId: T1, ...data } });
const said = (m: ErpBillMatchView) => [m.state, ...m.flags];
const taskOf = (m: { reviewTaskId: string | null }) => prisma.task.findUniqueOrThrow({ where: { id: m.reviewTaskId ?? '' }, include: { links: true } });
const audited = (action: string, entityId: string) => prisma.auditLog.findFirstOrThrow({ where: { tenantId: T1, action, entityId } });

beforeAll(async () => {
    await world.setUp();
    stock = await stockWorld(prisma, world);
    [owner, controller, clerk] = await Promise.all((['owner', 'controller', 'clerk'] as const).map((p) => world.ctxOf(T1, p)));
    w = await stock.erpWarehouse();
    item = await stock.item();
    bookId = (await createErpBook(clerk, { code: 'MATCH', entityLabel: 'Synthetic Ltd', taxpayerId: '123456781', openingPeriod: '2026-01' })).id;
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

afterEach(async () => {
    await prisma.erpPurchasingPolicy.deleteMany({ where: { tenantId: T1 } });
});

describe('release gate', () => {
    test('a mismatched purchase stays blocked for review, disputed or not, until somebody else accepts it', async () => {
        const order = await ordered('10', '8');
        const b = await bill(2500);
        const before = [await stock.balance(w.id, item.id), await prisma.erpStockMovement.count({ where: { tenantId: T1 } }), await prisma.erpCostEvent.count({ where: { tenantId: T1 } })];
        const blocked = await match(asks(order, b, '10', '25.00', { reviewerUserId: world.user.owner }));
        expect(said(blocked)).toEqual(['BLOCKED', 'QUANTITY']);
        expect(blocked).toMatchObject({
            revision: 1, live: true, version: 1, orderLabel: order.orderLabel, billNumber: b.billNumber, billNetMinor: 2500, matchedNetMinor: 2500,
            proposedByUserId: world.user.clerk, reviewedByUserId: null,
            lines: [{ billedQuantity: '10', orderedQuantity: '10', receivedQuantity: '8', alreadyBilledQuantity: '0', expectedNetMinor: 2500, flags: ['QUANTITY'] }],
        });
        const task = await taskOf(blocked);
        expect(task).toMatchObject({ sourceModule: 'ERP', status: 'OPEN', assigneeUserId: world.user.owner, links: [{ entityType: 'PURCHASE_ORDER', entityId: order.id }] });
        expect(task.dueOn?.toISOString().slice(0, 10)).toBe('2026-03-12');

        const nothingPosted = async () => {
            await expect(post(b)).rejects.toMatchObject({ details: { reason: 'ERP_BILL_MATCH_HOLDS', matchId: blocked.id } });
            expect(await prisma.erpSourceEvent.count({ where: { tenantId: T1, sourceId: b.id } })).toBe(0);
        };
        await nothingPosted();
        const disputed = await decide(blocked, 'DISPUTE');
        expect(disputed).toMatchObject({ state: 'DISPUTED', version: 2, reviewedByUserId: world.user.owner, reviewCode: 'QUANTITY_WRONG', reviewTaskId: blocked.reviewTaskId });
        expect((await taskOf(disputed)).status).toBe('OPEN');
        await nothingPosted();

        // Whoever proposed it accepts nothing, the clerk least of all.
        expect(await reasonOf(decide(disputed, 'ACCEPT', clerk))).toBe('ERP_INVENTORY_APPROVE_REQUIRED');
        const accepted = await decide(disputed, 'ACCEPT', controller, 'SUPPLIER_CREDIT_AGREED');
        expect(accepted).toMatchObject({ state: 'ACCEPTED', version: 3, reviewedByUserId: world.user.controller, reviewCode: 'SUPPLIER_CREDIT_AGREED', flags: ['QUANTITY'] });
        expect((await taskOf(accepted)).status).toBe('CLOSED');
        const posted = await post(b);
        expect(posted.bill.journalId).toBe(posted.journals[0].journalId);
        // Posted is final: the match says what it said.
        expect(await reasonOf(decide(accepted, 'DISPUTE'))).toBe('ERP_BILL_POSTED');
        expect(await reasonOf(match(asks(order, b, '8', '20.00', { expectedRevision: 1 })))).toBe('ERP_BILL_POSTED');

        // A match moved no stock and asked for no cost.
        expect([await stock.balance(w.id, item.id), await prisma.erpStockMovement.count({ where: { tenantId: T1 } }), await prisma.erpCostEvent.count({ where: { tenantId: T1 } })]).toEqual(before);
        expect((await audited('ERP_BILL_MATCH_PROPOSED', blocked.id)).detailsJson).toMatchObject({
            billId: b.id, purchaseOrderId: order.id, revision: 1, state: 'BLOCKED', flags: ['QUANTITY'], taskId: task.id, policyVersion: 0,
        });
        expect((await audited('ERP_BILL_MATCH_DISPUTED', blocked.id)).detailsJson).toMatchObject({ fromState: 'BLOCKED', reviewCode: 'QUANTITY_WRONG' });
        expect((await audited('ERP_BILL_MATCH_ACCEPTED', blocked.id)).detailsJson).toMatchObject({ fromState: 'DISPUTED', reviewCode: 'SUPPLIER_CREDIT_AGREED' });
    });

    test('a bill nobody matched posts as before, and so does one that agrees', async () => {
        const { id: neverOrdered } = await createErpSupplier(clerk, { legalName: 'Synthetic Office OOD', countryCode: 'BG' });
        expect((await post(await bill(1000, neverOrdered))).replayed).toBe(false);
        const order = await ordered('10', '10');
        const b = await bill(2500);
        const agreed = await match(asks(order, b, '10', '25.00'));
        expect(said(agreed)).toEqual(['MATCHED']);
        expect(agreed.reviewTaskId).toBeNull();
        expect((await post(b)).bill.journalId).not.toBeNull();
    });
});

describe('what a match is judged on', () => {
    test('the tolerances in force, which it keeps when they change', async () => {
        const order = await ordered('100', '100');
        const [near, far] = [await bill(25_500), await bill(1100)];
        await policy({ priceToleranceBp: 200, amountToleranceMinor: 100 });
        const kept = await match(asks(order, near, '99', '252.45'));
        // 252.45 for 247.50, and 2.55 beside it.
        expect(said(kept)).toEqual(['BLOCKED', 'AMOUNT']);
        const within = await match(asks(order, near, '99', '252.45', { expectedRevision: 1 }));
        expect(within).toMatchObject({ priceToleranceBp: 200, amountToleranceMinor: 100, quantityToleranceBp: 0, policyVersion: 1 });
        await prisma.erpPurchasingPolicy.updateMany({ where: { tenantId: T1 }, data: { amountToleranceMinor: 300, version: 2 } });
        const now = await match(asks(order, near, '99', '252.45', { expectedRevision: 2 }));
        expect(said(now)).toEqual(['WITHIN_TOLERANCE']);
        expect((await getErpBillMatch(clerk, within.id))).toMatchObject({ state: 'BLOCKED', live: false, amountToleranceMinor: 100, policyVersion: 1 });
        // The rest of the delivery is one unit: four of them are too many.
        expect(said(await match(asks(order, far, '4', '10.00')))).toEqual(['BLOCKED', 'QUANTITY']);
    });

    test('what other bills already ask for: one delivery is billed once, however many arrive at once', async () => {
        const order = await ordered('10', '10');
        const bills = [];
        for (let i = 0; i < 8; i++) bills.push(await bill(2500));
        const matches = await Promise.all(bills.map((b) => match(asks(order, b, '10', '25.00'))));
        expect(matches.filter((m) => m.state === 'MATCHED')).toHaveLength(1);
        expect(matches.filter((m) => m.state === 'BLOCKED' && m.flags.join() === 'QUANTITY')).toHaveLength(7);
        expect(matches.map((m) => Number(m.lines[0].alreadyBilledQuantity)).sort((a, b) => a - b)).toEqual([0, 10, 20, 30, 40, 50, 60, 70]);
        const posted = await Promise.allSettled(bills.map((b) => post(b)));
        expect(posted.filter((p) => p.status === 'fulfilled')).toHaveLength(1);
    });

    test('a bill matched before its goods came is matched again when they do', async () => {
        const order = await ordered('10', '6');
        const b = await bill(2500);
        const early = await match(asks(order, b, '10', '25.00'));
        expect(said(early)).toEqual(['BLOCKED', 'QUANTITY']);
        await receive(order, '4');
        // What was judged stays as it was judged.
        expect(await getErpBillMatch(clerk, early.id)).toEqual(early);
        const late = await match(asks(order, b, '10', '25.00', { expectedRevision: 1 }));
        expect(late).toMatchObject({ revision: 2, state: 'MATCHED', reviewTaskId: null });
        expect(await getErpBillMatch(clerk, early.id)).toMatchObject({ live: false, version: 2, state: 'BLOCKED' });
        expect((await taskOf(early)).status).toBe('CANCELED');
        expect((await post(b)).replayed).toBe(false);
        const listed = await listErpBillMatches(clerk, { billId: b.id });
        expect(listed.items.map((m) => m.id)).toEqual([late.id]);
        expect((await listErpBillMatches(clerk, { billId: b.id, includeReplaced: true })).items.map((m) => m.id)).toEqual([late.id, early.id]);
        const first = await listErpBillMatches(clerk, { purchaseOrderId: order.id, includeReplaced: true, limit: 1 });
        expect((await listErpBillMatches(clerk, { purchaseOrderId: order.id, includeReplaced: true, limit: 1, cursor: first.nextCursor ?? '' })).items.map((m) => m.id)).toEqual([early.id]);
    });
});

describe('a dispute', () => {
    test('is not lifted by matching the bill again, and an accepted match is disputed before it is replaced', async () => {
        const order = await ordered('10', '10');
        const b = await bill(2500);
        const agreed = await match(asks(order, b, '10', '25.00'));
        const disputed = await decide(agreed, 'DISPUTE', owner, 'GOODS_FAULTY');
        const task = await taskOf(disputed);
        expect(task).toMatchObject({ sourceModule: 'ERP', status: 'OPEN', assigneeUserId: null });
        const again = await match(asks(order, b, '10', '25.00', { expectedRevision: 1 }));
        expect(said(again)).toEqual(['BLOCKED', 'PRIOR_DISPUTE']);
        expect((await taskOf(disputed)).status).toBe('CANCELED');
        const third = await match(asks(order, b, '10', '25.00', { expectedRevision: 2 }));
        expect(said(third)).toEqual(['BLOCKED', 'PRIOR_DISPUTE']);
        expect(await reasonOf(post(b))).toBe('ERP_BILL_MATCH_HOLDS');
        const accepted = await decide(third, 'ACCEPT', owner, 'OTHER');
        expect(await reasonOf(match(asks(order, b, '9', '22.50', { expectedRevision: 3 })))).toBe('ERP_BILL_MATCH_STATE');
        // Changing one's mind before it is posted opens a task of its own.
        const back = await decide(accepted, 'DISPUTE', controller, 'PRICE_WRONG');
        expect(back.reviewTaskId).not.toBe(third.reviewTaskId);
        expect(await reasonOf(decide(back, 'DISPUTE'))).toBe('ERP_BILL_MATCH_STATE');
        await decide(back, 'ACCEPT', owner, 'PRICE_AGREED');
        expect((await post(b)).replayed).toBe(false);
    });

    test('one decision wins, and a stale page decides nothing', async () => {
        const order = await ordered('10', '1');
        const blocked = await match(asks(order, await bill(2500), '10', '25.00'));
        const raced = await Promise.all([decide(blocked, 'ACCEPT', owner), decide(blocked, 'ACCEPT', controller), decide(blocked, 'DISPUTE', owner), decide(blocked, 'DISPUTE', controller)].map(reasonOf));
        expect(raced.sort()).toEqual(['ERP_STALE_VERSION', 'ERP_STALE_VERSION', 'ERP_STALE_VERSION', 'resolved']);
        expect(await prisma.auditLog.count({ where: { tenantId: T1, entityId: blocked.id, action: { in: ['ERP_BILL_MATCH_ACCEPTED', 'ERP_BILL_MATCH_DISPUTED'] } } })).toBe(1);
        await expect(decide(blocked, 'ACCEPT')).rejects.toMatchObject({ details: { reason: 'ERP_STALE_VERSION', latest: { id: blocked.id, version: 2 } } });
    });

    test('a posting beside a dispute: one of them happens, never both', async () => {
        for (let i = 0; i < 4; i++) {
            const order = await ordered('10', '10');
            const b = await bill(2500);
            const agreed = await match(asks(order, b, '10', '25.00'));
            const [posted, disputed] = await Promise.all([reasonOf(post(b)), reasonOf(decide(agreed, 'DISPUTE'))]);
            const outcome = [posted, disputed].join();
            expect(['resolved,ERP_BILL_POSTED', 'ERP_BILL_MATCH_HOLDS,resolved']).toContain(outcome);
            const { journalId } = await prisma.erpSupplierBill.findUniqueOrThrow({ where: { id: b.id } });
            expect(journalId !== null).toBe(posted === 'resolved');
        }
    });
});

describe('proposing', () => {
    test('a repeated command answers with its match, and never means something else', async () => {
        const order = await ordered('10', '10');
        const [b, other] = [await bill(2500), await bill(2500)];
        const input = asks(order, b, '10', '25.00');
        const raced = await Promise.all([1, 2, 3, 4].map(() => proposeErpBillMatch(clerk, input)));
        expect(new Set(raced.map((r) => r.match.id)).size).toBe(1);
        expect(raced.filter((r) => !r.replayed)).toHaveLength(1);
        expect(await prisma.erpBillMatch.count({ where: { tenantId: T1, billId: b.id } })).toBe(1);
        expect(await reasonOf(match({ ...input, lines: [{ ...input.lines[0], quantity: '9' }] }))).toBe('ERP_BILL_MATCH_COMMAND_REUSED');
        const reused = await Promise.all([reasonOf(match(asks(order, other, '1', '2.50', { commandId: input.commandId }))), reasonOf(match(input))]);
        expect(reused).toEqual(['ERP_BILL_MATCH_COMMAND_REUSED', 'resolved']);
        await expect(match(asks(order, b, '10', '25.00'))).rejects.toMatchObject({ details: { reason: 'ERP_STALE_VERSION', latest: { revision: 1 } } });
        expect(await reasonOf(match(asks(order, b, '10', '25.00', { expectedRevision: 2 })))).toBe('ERP_STALE_VERSION');
    });

    test('names one supplier’s approved bill and approved order, and lines of that order', async () => {
        const order = await ordered('10', '10');
        const b = await bill(2500);
        const line = order.lines[0].id;
        const { order: draft } = await createErpPurchaseOrder(clerk, {
            supplierId, warehouseId: w.id, expectedDay: '2026-04-15', lines: [{ itemId: item.id, quantity: '1', unitPrice: '2.50' }], commandId: stockCommand(),
        });
        expect(await reasonOf(match(asks(draft, b, '1', '2.50')))).toBe('ERP_PURCHASE_ORDER_STATE');
        const elsewhere = (await createErpSupplier(clerk, { legalName: 'Another EOOD', countryCode: 'BG' })).id;
        expect(await reasonOf(match(asks(await ordered('10', null, elsewhere), b, '10', '25.00')))).toBe('ERP_BILL_MATCH_SUPPLIER');
        const { bill: captured } = await captureErpSupplierBill(clerk, { bookId, supplierId, commandId: stockCommand(), mimeType: 'text/plain', bytes: Buffer.from(`NUMBER: ${randomUUID()} @9900`) });
        expect(await reasonOf(match(asks(order, captured as Bill, '1', '2.50')))).toBe('ERP_BILL_STATE');
        expect(await reasonOf(match(asks(order, { ...b, id: 'no-such-bill' }, '1', '2.50')))).toBe('status-404');

        const wrong = async (lines: ErpBillMatchInput['lines']) => reasonOf(match(asks(order, b, '1', '1', { lines })));
        expect(await wrong([])).toBe('ERP_FIELD_INVALID');
        expect(await wrong([{ purchaseOrderLineId: draft.lines[0].id, quantity: '1', net: '2.50' }])).toBe('ERP_BILL_MATCH_LINE_UNKNOWN');
        expect(await wrong([1, 2].map(() => ({ purchaseOrderLineId: line, quantity: '1', net: '2.50' })))).toBe('ERP_BILL_MATCH_LINE_REPEATED');
        expect(await wrong([{ purchaseOrderLineId: line, quantity: '0', net: '2.50' }])).toBe('ERP_BILL_MATCH_QUANTITY_INVALID');
        expect(await wrong([{ purchaseOrderLineId: line, quantity: '1', net: '2.505' }])).toBe('ERP_BILL_MATCH_AMOUNT_INVALID');
        for (const reviewerUserId of [world.user.clerk, world.user.reader, 'nobody-here']) {
            expect(await reasonOf(match(asks(order, b, '9', '1.00', { reviewerUserId })))).toBe('ERP_BILL_MATCH_REVIEWER_INELIGIBLE');
        }
        // Nor somebody without a seat, where ERP is bought by the seat (#6939).
        expect(await withSeatsFor(prisma, T1, 'ERP', [world.user.clerk], () =>
            reasonOf(match(asks(order, b, '9', '1.00', { reviewerUserId: world.user.owner }))))).toBe('ERP_PERSON_WITHOUT_SEAT');
        expect(await prisma.erpBillMatch.count({ where: { tenantId: T1, billId: b.id } })).toBe(0);
    });
});

describe('who may', () => {
    test('propose with purchasing, decide with approve as somebody else, and read with view', async () => {
        const order = await ordered('10', '1');
        const b = await bill(2500);
        const reader = await world.ctxOf(T1, 'reader');
        const auditor = await world.ctxOf(T1, 'auditor');
        for (const ctx of [reader, auditor, { ...clerk, apiKeyId: 'key-1' }]) {
            expect(await reasonOf(match(asks(order, b, '10', '25.00'), ctx))).not.toBe('resolved');
        }
        // An owner may propose too, and then accepts nothing of their own.
        const own = await match(asks(order, b, '10', '25.00'), owner);
        expect(await reasonOf(decide(own, 'ACCEPT', owner))).toBe('ERP_BILL_MATCH_SECOND_PERSON');
        expect(await prisma.auditLog.count({ where: { tenantId: T1, action: 'AUTHZ_DENIED', entityId: own.id } })).toBe(1);
        for (const ctx of [clerk, reader, auditor, { ...controller, apiKeyId: 'key-1' }]) expect(await reasonOf(decide(own, 'DISPUTE', ctx))).not.toBe('resolved');
        expect(await getErpBillMatch(owner, own.id)).toEqual(own);
        expect((await decide(own, 'DISPUTE', owner)).state).toBe('DISPUTED');
        expect(await reasonOf(decideErpBillMatch(controller, own.id, { expectedVersion: 2, decision: 'ACCEPT', reviewCode: 'QUANTITY_WRONG' }))).toBe('ERP_FIELD_INVALID');
    });

    test('nobody in another workspace, or in one without ERP', async () => {
        const order = await ordered('10', '10');
        const b = await bill(2500);
        const own = await match(asks(order, b, '10', '25.00'));
        const [other, off] = [await world.ctxOf(world.T2, 'owner2'), await world.ctxOf(world.T3, 'owner3')];
        for (const ctx of [other, off]) {
            expect(await reasonOf(getErpBillMatch(ctx, own.id))).not.toBe('resolved');
            expect(await reasonOf(decide(own, 'DISPUTE', ctx))).not.toBe('resolved');
            expect(await reasonOf(match(asks(order, b, '10', '25.00', { expectedRevision: 1 }), ctx))).not.toBe('resolved');
        }
        expect((await listErpBillMatches(other)).items).toEqual([]);
        expect(await reasonOf(listErpBillMatches(off))).not.toBe('resolved');
    });
});

describe('the database', () => {
    test('refuses what the usecases refuse, whoever writes it', async () => {
        const order = await ordered('10', '6');
        const b = await bill(2500);
        const held = await match(asks(order, b, '10', '25.00'));
        const refused = async (act: Promise<unknown>) => expect(act).rejects.toThrow(/ERP_BILL_MATCH_FIXED|ERP_BILL_MATCH_HOLDS|ErpBillMatch_/);
        const change = (data: Parameters<typeof prisma.erpBillMatch.update>[0]['data']) => prisma.erpBillMatch.update({ where: { id: held.id }, data: { version: 2, ...data } });
        const byOwner = { reviewedByUserId: world.user.owner, reviewedAt: new Date(), reviewCode: 'OTHER' };

        await refused(change({ state: 'MATCHED', flags: [] }));
        await refused(change({ state: 'WITHIN_TOLERANCE' }));
        await refused(change({ quantityToleranceBp: 10_000 }));
        await refused(change({ state: 'ACCEPTED' }));
        await refused(change({ state: 'ACCEPTED', ...byOwner, reviewedByUserId: world.user.clerk }));
        await refused(change({ state: 'ACCEPTED', ...byOwner, reviewCode: 'NOT_ORDERED' }));
        await refused(change({ state: 'ACCEPTED', ...byOwner, version: 5 }));
        await refused(prisma.erpBillMatchLine.updateMany({ where: { matchId: held.id }, data: { receivedQuantity: 10 } }));
        await refused(prisma.erpBillMatchLine.updateMany({ where: { matchId: held.id }, data: { billedQuantity: 6, billedQuantityText: '6' } }));

        // The bill gains no journal while it is held, and nothing posts for it.
        await refused(prisma.erpSupplierBill.update({ where: { id: b.id }, data: { journalId: 'by-hand', version: { increment: 1 } } }));
        const [event] = await prisma.erpSourceEvent.findMany({ where: { tenantId: T1, sourceSystem: 'ERP_BILLS' }, take: 1 });
        const { id: _id, payloadJson, ...rest } = event as typeof event & { payloadJson?: unknown };
        await refused(prisma.erpSourceEvent.create({ data: { ...rest, ...(payloadJson ? { payloadJson } : {}), eventId: randomUUID(), sourceId: b.id } as never }));

        // A match by hand says what the order says, or is not written.
        const { lines, billNumber: _n, orderLabel: _o, id: _m, pricesShown: _p, ...row } = held;
        const written = { ...row, tenantId: T1, billId: (await bill(2500)).id, commandId: stockCommand(), commandHash: 'a'.repeat(64) };
        const says = { ...lines[0], id: undefined, tenantId: T1 };
        const byHand = (over: Record<string, unknown>, line: Record<string, unknown> | null) => prisma.$transaction(async (tx) => {
            const m = await tx.erpBillMatch.create({ data: { ...written, ...over, commandId: stockCommand() } as never });
            if (line) await tx.erpBillMatchLine.create({ data: { ...says, ...line, matchId: m.id } as never });
        });
        const elsewhere = { alreadyBilledQuantity: '10' };
        await refused(byHand({}, null));
        await refused(byHand({}, {}));
        await refused(byHand({ state: 'WITHIN_TOLERANCE', flags: [] }, { ...elsewhere, flags: [] }));
        await refused(byHand({ state: 'MATCHED', flags: [], quantityToleranceBp: 10_000 }, { ...elsewhere, flags: [] }));
        await refused(byHand({ revision: 2 }, elsewhere));
        await refused(byHand({ reviewTaskId: null }, elsewhere));
        await refused(byHand({}, { ...elsewhere, receivedQuantity: '10' }));
        await refused(byHand({}, { ...elsewhere, expectedNetMinor: 1 }));
        await refused(byHand({ state: 'DISPUTED', ...byOwner }, elsewhere));
        await byHand({}, elsewhere);
        // A second match of one bill waits for the first to be replaced.
        await expect(byHand({ revision: 2 }, elsewhere)).rejects.toThrow(/ErpBillMatch|Unique/);
    });

    test('says which rule refused: a dispute, an acceptance, a posted bill, the tolerances, the supplier and the lines', async () => {
        const order = await ordered('10', '10');
        const b = await bill(2500);
        const agreed = await match(asks(order, b, '10', '25.00'));
        const change = (id: string, data: Parameters<typeof prisma.erpBillMatch.update>[0]['data']) => prisma.erpBillMatch.update({ where: { id }, data });
        const gainsJournal = () => prisma.erpSupplierBill.update({ where: { id: b.id }, data: { journalId: 'by-hand', version: { increment: 1 } } });

        const disputed = await decide(agreed, 'DISPUTE');
        await expect(gainsJournal()).rejects.toThrow(/ERP_BILL_MATCH_HOLDS/);

        // The next match of a disputed bill, written by hand as if nobody had disputed it.
        const { lines, billNumber: _n, orderLabel: _o, id: _m, pricesShown: _p, ...row } = agreed;
        const next = (over: Record<string, unknown>, line: Record<string, unknown> | null = {}) => prisma.$transaction(async (tx) => {
            await tx.erpBillMatch.update({ where: { id: disputed.id }, data: { live: false, version: disputed.version + 1 } });
            const m = await tx.erpBillMatch.create({ data: {
                ...row, tenantId: T1, revision: 2, state: 'BLOCKED', flags: ['PRIOR_DISPUTE'], reviewTaskId: disputed.reviewTaskId,
                commandId: stockCommand(), commandHash: 'a'.repeat(64), ...over,
            } as never });
            if (line) await tx.erpBillMatchLine.create({ data: { ...lines[0], id: undefined, tenantId: T1, matchId: m.id, ...line } as never });
        });
        await expect(next({ state: 'MATCHED', flags: [], reviewTaskId: null })).rejects.toThrow(/a dispute ends when a second person accepts it/);
        await expect(next({ quantityToleranceBp: 500 })).rejects.toThrow(/under the tolerances in force/);
        await expect(next({}, null)).rejects.toThrow(/written with all its lines/);
        await expect(next({ lineCount: 2 })).rejects.toThrow(/written with all its lines/);
        const elsewhere = await ordered('10', null, (await createErpSupplier(clerk, { legalName: 'Third EOOD', countryCode: 'BG' })).id);
        await expect(next({ purchaseOrderId: elsewhere.id }, null)).rejects.toThrow(/not one supplier's in one currency/);

        const accepted = await decide(disputed, 'ACCEPT', controller, 'OTHER');
        await expect(change(accepted.id, { live: false, version: accepted.version + 1 })).rejects.toThrow(/an accepted match is disputed before it is replaced/);
        await post(b);
        const byOwner = { reviewedByUserId: world.user.owner, reviewedAt: new Date(), reviewCode: 'OTHER' };
        await expect(change(accepted.id, { state: 'DISPUTED', ...byOwner, version: accepted.version + 1 })).rejects.toThrow(/a posted bill's match never changes/);
    });
});
