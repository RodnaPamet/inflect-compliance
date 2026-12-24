/**
 * What the P25 hardening review drives through people's own steps: orders to
 * suppliers, bills, customer orders, approved corrections and undoings
 * (Inflect Business P25.H). Each step is ONE function here, so a change to who
 * confirms an order or how a bill posts is made in one place.
 *
 * `owner` and `controller` (OWNER) prepare and approve, `clerk` (EDITOR) does
 * the daily work.
 */
import type { PrismaClient } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import type { LedgerWorld } from './erp-ledger-fixture';
import { stockCommand, stockTables, stockWorld, type StockWorld } from './erp-stock-fixture';
import { createErpBook, openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { addErpTaxRegistration, createErpCustomer, createErpSupplier } from '@/app-layer/usecases/erp/master-records';
import { approveErpSupplierBill, captureErpSupplierBill } from '@/app-layer/usecases/erp/supplier-bills';
import { postErpSupplierBill } from '@/app-layer/usecases/erp/document-posting';
import { proposeErpBillMatch } from '@/app-layer/usecases/erp/bill-matches';
import { approveErpPurchaseOrder, createErpPurchaseOrder, submitErpPurchaseOrder, type ErpPurchaseOrderView } from '@/app-layer/usecases/erp/purchase-orders';
import { receiveErpPurchaseOrder, returnErpPurchaseOrderToSupplier } from '@/app-layer/usecases/erp/purchase-receipts';
import { confirmErpSalesOrder, createErpSalesOrder, type ErpSalesOrderInput, type ErpSalesOrderView } from '@/app-layer/usecases/erp/sales-orders';
import { decideStockCorrection, prepareStockCorrection, prepareStockReversal } from '@/app-layer/usecases/erp/stock-corrections';
import { openErpAreas } from './erp-cutover-fixture';

const money = (minor: number) => (minor / 100).toFixed(2);

/** `month` (YYYY-MM): the book opens in it and its bills are dated in it; left out, early 2026. */
export async function stockReviewWorld(prisma: PrismaClient, world: LedgerWorld, opts: { month?: string } = {}) {
    const billDay = opts.month ? `${opts.month}-01` : '2026-02-10';
    const dueDay = opts.month ? `${opts.month}-28` : '2026-03-12';
    const { T1 } = world;
    const stock: StockWorld = await stockWorld(prisma, world);
    const [owner, controller, clerk] = await Promise.all((['owner', 'controller', 'clerk'] as const).map((p) => world.ctxOf(T1, p)));
    const customerId = (await createErpCustomer(owner, { legalName: 'Synthetic Buyer EOOD', countryCode: 'BG' })).id;
    const supplierId = (await createErpSupplier(owner, { legalName: 'Synthetic Supplies EOOD', countryCode: 'BG' })).id;
    await addErpTaxRegistration(owner, { supplierId }, { registrationKind: 'VAT', countryCode: 'BG', registrationNumber: '123456789', validFrom: '2026-01-01' });

    let bookId = '';
    let billSeq = 0;
    /** The one book bills are captured in, made on first use. */
    async function book(): Promise<string> {
        if (bookId) return bookId;
        bookId = (await createErpBook(clerk, { code: 'REVIEW', entityLabel: 'Synthetic Ltd', taxpayerId: '123456781', openingPeriod: opts.month ?? '2026-01' })).id;
        await openErpAreas(prisma, { tenantId: clerk.tenantId, bookId, ownerUserId: owner.userId, controllerUserId: controller.userId });
        if (!opts.month) await openErpFiscalPeriod(clerk, bookId, { periodCode: '2026-02' });
        const account = (code: string, nature: 'DEBIT' | 'CREDIT', extra: Record<string, unknown> = {}) =>
            createErpAccount(clerk, bookId, { code, label: `Account ${code}`, nature, kind: 'POSTING', effectiveFrom: '2026-01-01', ...extra });
        await account('401', 'CREDIT', { controlKind: 'PAYABLE' });
        await account('4531', 'DEBIT', { controlKind: 'VAT' });
        await account('602', 'DEBIT');
        return bookId;
    }

    /** An approved order for one item, sent to the supplier and not received. */
    async function purchase(warehouseId: string, lines: Array<{ itemId: string; quantity: string; unitPrice?: string }>): Promise<ErpPurchaseOrderView> {
        const { order } = await createErpPurchaseOrder(clerk, {
            supplierId, warehouseId, expectedDay: '2026-04-15', lines: lines.map((l) => ({ unitPrice: '2.50', ...l })), commandId: stockCommand(),
        });
        const sent = await submitErpPurchaseOrder(clerk, order.id, { expectedVersion: order.version, approverUserId: world.user.owner });
        return approveErpPurchaseOrder(owner, order.id, { expectedVersion: sent.version, expectedContentHash: sent.contentHash! });
    }
    const receive = (order: ErpPurchaseOrderView, binId: string, quantity: string) =>
        receiveErpPurchaseOrder(clerk, order.id, { lines: [{ orderLineId: order.lines[0].id, binId, quantity }], commandId: stockCommand() });
    const sendBack = (order: ErpPurchaseOrderView, binId: string, quantity: string) =>
        returnErpPurchaseOrderToSupplier(clerk, order.id, { lines: [{ orderLineId: order.lines[0].id, binId, quantity }], commandId: stockCommand() });

    /** An approved bill of the supplier for this much without VAT, not posted. A company outside VAT asks for a rate of 0. */
    async function bill(netMinor: number, vatRateBp = 2000) {
        const number = String(8_000_000 + ++billSeq);
        const vat = Math.round((netMinor * vatRateBp) / 10_000);
        const bytes = Buffer.from([
            'SUPPLIER_VAT: BG123456789 @9800', `NUMBER: ${number} @9900`, `DATE: ${billDay} @9700`, `DUE: ${dueDay} @9500`, 'CURRENCY: EUR @9900',
            `TOTAL_NET: ${money(netMinor)}`, `TOTAL_VAT: ${money(vat)}`, `TOTAL: ${money(netMinor + vat)} @9600`, `LINE: ${vatRateBp} ${money(netMinor)} @9400`,
        ].join('\n'), 'utf8');
        const { bill: captured } = await captureErpSupplierBill(clerk, { bookId: await book(), supplierId, commandId: stockCommand(), mimeType: 'text/plain', bytes });
        return approveErpSupplierBill(controller, captured.id, {
            expectedVersion: captured.version, billNumber: number, documentDay: billDay, dueDay, currency: 'EUR',
            lines: [{ vatRateBp, net: money(netMinor) }], total: money(netMinor + vat), iban: null, expenseAccountCode: '602', acknowledgedFlags: captured.captureFlags,
        });
    }
    /** The bill said to be for this much of the order's first line, at 2.50 each unless told. */
    const matchBill = async (billId: string, order: ErpPurchaseOrderView, quantity: number, expectedRevision = 0, unitMinor = 250) =>
        (await proposeErpBillMatch(clerk, {
            billId, purchaseOrderId: order.id, expectedRevision, commandId: stockCommand(),
            lines: [{ purchaseOrderLineId: order.lines[0].id, quantity: String(quantity), net: money(quantity * unitMinor) }],
        })).match;
    async function postBill(billId: string, ctx: RequestContext = clerk) {
        const { version } = await prisma.erpSupplierBill.findUniqueOrThrow({ where: { id: billId } });
        return postErpSupplierBill(ctx, billId, { expectedVersion: version, payableAccount: '401', vatAccount: '4531' });
    }

    /** A customer's order, confirmed: its stock may be held and sent. */
    async function salesOrder(warehouseId: string, lines: ErpSalesOrderInput['lines'], over: Partial<ErpSalesOrderInput> = {}): Promise<ErpSalesOrderView> {
        const { order } = await createErpSalesOrder(clerk, {
            customerId, warehouseId, orderedDay: new Date().toISOString().slice(0, 10), lines, commandId: stockCommand(), ...over,
        });
        return confirmErpSalesOrder(clerk, order.id, { expectedVersion: order.version });
    }

    type CorrectionInput = Parameters<typeof prepareStockCorrection>[1];
    /** A correction one person prepares and another approves. */
    async function correct(input: Omit<CorrectionInput, 'commandId'>) {
        const { correction } = await prepareStockCorrection(owner, { ...input, commandId: stockCommand() });
        return decideStockCorrection(controller, correction.id, { decision: 'APPROVE', contentHash: correction.contentHash });
    }
    /** A movement undone the way the product undoes one. */
    async function undo(movementId: string) {
        const { correction } = await prepareStockReversal(owner, { movementId, commandId: stockCommand() });
        return decideStockCorrection(controller, correction.id, { decision: 'APPROVE', contentHash: correction.contentHash });
    }

    /** Everything the review writes, in the order the keys allow. */
    async function tearDown(): Promise<void> {
        const files = await prisma.erpSupplierBill.findMany({ where: { tenantId: { in: world.tenants } }, select: { fileRecordId: true } });
        const tables = stockTables(prisma);
        await world.tearDown([
            (q) => prisma.tenantApiKey.deleteMany(q),
            (q) => prisma.registeredAgent.deleteMany(q),
            (q) => prisma.erpBillMatch.deleteMany(q),
            (q) => prisma.erpOpenItem.deleteMany(q),
            (q) => prisma.erpSourceEvent.deleteMany(q),
            (q) => prisma.erpJournalLine.deleteMany(q),
            (q) => prisma.erpJournal.deleteMany(q),
            (q) => prisma.erpSupplierBill.deleteMany(q),
            () => prisma.fileRecord.deleteMany({ where: { id: { in: files.map((f) => f.fileRecordId) } } }),
            ...tables.slice(0, 5),
            (q) => prisma.erpReorderProposal.deleteMany(q),
            (q) => prisma.erpReorderRule.deleteMany(q),
            (q) => prisma.erpPurchaseOrder.deleteMany(q),
            (q) => prisma.erpPurchasingPolicy.deleteMany(q),
            (q) => prisma.erpSupplierItemTerm.deleteMany(q),
            (q) => prisma.erpItemBarcode.deleteMany(q),
            ...tables.slice(5),
            (q) => prisma.erpAccount.deleteMany(q),
            (q) => prisma.erpTaxRegistration.deleteMany(q),
            (q) => prisma.erpSupplier.deleteMany(q),
            (q) => prisma.erpCustomer.deleteMany(q),
        ]);
    }

    return { stock, owner, controller, clerk, customerId, supplierId, book, purchase, receive, sendBack, bill, matchBill, postBill, salesOrder, correct, undo, tearDown };
}
export type StockReviewWorld = Awaited<ReturnType<typeof stockReviewWorld>>;
