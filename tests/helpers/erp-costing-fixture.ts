/**
 * A company whose stock is valued (Inflect Business P26): the hardening
 * world of P25 in the current month, with the accounts and an approved
 * costing policy. Every figure is made by the usecases, as people would.
 */
import type { PrismaClient } from '@prisma/client';
import type { LedgerWorld } from './erp-ledger-fixture';
import { stockCommand, type StockWarehouse } from './erp-stock-fixture';
import { stockReviewWorld } from './erp-stock-review-fixture';
import type { StockActivationLineRequest } from '@/app-layer/usecases/erp/stock-activations';
import { openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { dispatchErpSalesOrder, reserveErpSalesOrder } from '@/app-layer/usecases/erp/sales-order-stock';
import { dispatchErpStockTransfer, receiveErpStockTransfer } from '@/app-layer/usecases/erp/stock-transfers';
import { approveErpCostAdjustment, prepareErpCostAdjustment, type ErpCostAdjustmentInput } from '@/app-layer/usecases/erp/costing/adjustments';
import { runErpStockCosting } from '@/app-layer/usecases/erp/costing/run';
import { approveErpCostPolicy, assignErpWarehouseBook, prepareErpCostPolicy, type ErpCostPolicyInput } from '@/app-layer/usecases/erp/costing/setup';

const sofiaDay = (at: number): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(new Date(at));
/** Today, as the companies in these suites live it. */
export const sofiaToday = (): string => sofiaDay(Date.now());

export const COST_ACCOUNTS = {
    inventoryAccount: '304', costOfSalesAccount: '7041', receivedAccount: '4019', gainAccount: '709', lossAccount: '609', writeDownAccount: '6081',
} as const;

export async function costingWorld(prisma: PrismaClient, world: LedgerWorld) {
    // The month yesterday was in: a warehouse opens an hour ago, which on a first of the month is the month before.
    const month = sofiaDay(Date.now() - 86_400_000).slice(0, 7);
    const review = await stockReviewWorld(prisma, world, { month });
    const { clerk, owner, controller } = review;
    const bookId = await review.book();
    if (sofiaToday().slice(0, 7) !== month) await openErpFiscalPeriod(clerk, bookId, { periodCode: sofiaToday().slice(0, 7) });
    const account = (code: string, nature: 'DEBIT' | 'CREDIT', extra: Record<string, unknown> = {}) =>
        createErpAccount(clerk, bookId, { code, label: `Account ${code}`, nature, kind: 'POSTING', effectiveFrom: `${month}-01`, ...extra });
    await account(COST_ACCOUNTS.inventoryAccount, 'DEBIT', { controlKind: 'INVENTORY' });
    await account(COST_ACCOUNTS.costOfSalesAccount, 'DEBIT');
    await account(COST_ACCOUNTS.receivedAccount, 'CREDIT');
    await account(COST_ACCOUNTS.gainAccount, 'CREDIT');
    await account(COST_ACCOUNTS.lossAccount, 'DEBIT');
    await account(COST_ACCOUNTS.writeDownAccount, 'DEBIT');
    await account('101', 'CREDIT');
    await account('6021', 'DEBIT');

    /** A policy one person prepares and another approves. */
    async function policy(over: Partial<ErpCostPolicyInput> = {}) {
        const prepared = await prepareErpCostPolicy(owner, bookId, { ...COST_ACCOUNTS, commandId: stockCommand(), effectiveFrom: `${month}-01`, costMethod: 'WEIGHTED_AVERAGE', ...over });
        return approveErpCostPolicy(controller, prepared.id, { expectedVersion: prepared.version, contentHash: prepared.contentHash });
    }
    /** A warehouse ERP keeps, in the company's books. */
    async function warehouse(lines?: (w: StockWarehouse) => StockActivationLineRequest[]): Promise<StockWarehouse> {
        const w = await review.stock.erpWarehouse(lines);
        await assignErpWarehouseBook(owner, bookId, { warehouseId: w.id });
        return w;
    }
    const run = () => runErpStockCosting(owner, bookId);

    type Ask = Pick<ErpCostAdjustmentInput, 'kind' | 'causeCode' | 'lines'> & Partial<ErpCostAdjustmentInput>;
    const prepare = (input: Ask) => prepareErpCostAdjustment(owner, bookId, { commandId: stockCommand(), day: sofiaToday(), evidenceReference: 'DOC-1', ...input });
    /** An adjustment one person prepares and another approves. */
    async function adjust(input: Ask) {
        const prepared = await prepare(input);
        return approveErpCostAdjustment(controller, prepared.id, { expectedVersion: prepared.version, contentHash: prepared.contentHash });
    }

    /** Goods bought and received; gives the order and the receipt's one line. */
    async function received(w: StockWarehouse, itemId: string, quantity: string, unitPrice: string, order?: Awaited<ReturnType<typeof review.purchase>>) {
        const bought = order ?? (await review.purchase(w.id, [{ itemId, quantity, unitPrice }]));
        await review.receive(bought, w.a1, quantity);
        const line = await prisma.erpStockMovementLine.findFirstOrThrow({ where: { sourceLineId: bought.lines[0].id }, orderBy: { movement: { movementNumber: 'desc' } }, select: { id: true, movementId: true } });
        return { order: bought, lineId: line.id, movementId: line.movementId };
    }
    /** Goods sold and sent. */
    async function sold(w: StockWarehouse, itemId: string, quantity: string, unitPrice = '100') {
        const order = await review.salesOrder(w.id, [{ itemId, quantity, unitPrice, vatRateBp: 2000 }]);
        await reserveErpSalesOrder(clerk, order.id, { commandId: stockCommand() });
        const { movement } = await dispatchErpSalesOrder(clerk, order.id, { commandId: stockCommand() });
        return { order, movementId: movement.id };
    }
    /** Goods sent to another warehouse, and what of them has arrived there. */
    async function moved(from: StockWarehouse, to: StockWarehouse, itemId: string, quantity: string, arrive = quantity) {
        const { transfer, movement } = await dispatchErpStockTransfer(clerk, { fromWarehouseId: from.id, toWarehouseId: to.id, lines: [{ itemId, quantity }], commandId: stockCommand() });
        const arrival = arrive === '0' ? null : await arrived(transfer.id, transfer.lines[0].id, to, arrive);
        return { transfer, sentId: movement.id, arrivedId: arrival?.movement.id ?? null };
    }
    const arrived = (transferId: string, lineId: string, to: StockWarehouse, quantity: string) =>
        receiveErpStockTransfer(clerk, transferId, { lines: [{ transferLineId: lineId, binId: to.a1, quantity }], commandId: stockCommand() });
    /** `quantity/value` of an item in a warehouse. */
    async function worth(w: StockWarehouse, itemId: string): Promise<string> {
        const p = await prisma.erpValuePool.findFirst({ where: { warehouseId: w.id, itemId } });
        return p ? `${p.quantity}/${p.valueMinor}` : 'none';
    }
    /** Every account's balance, debit positive, in posted journals. */
    async function ledger(): Promise<Record<string, number>> {
        const rows = await prisma.$queryRawUnsafe<{ code: string; minor: number }[]>(
            `SELECT a."code", SUM(l."debitMinor" - l."creditMinor")::int AS "minor" FROM "ErpJournalLine" l JOIN "ErpJournal" j ON j."id" = l."journalId"
               JOIN "ErpAccount" a ON a."id" = l."accountId" WHERE j."bookId" = $1 AND j."status" = 'POSTED' GROUP BY 1 HAVING SUM(l."debitMinor" - l."creditMinor") <> 0 ORDER BY 1`, bookId,
        );
        return Object.fromEntries(rows.map((r) => [r.code, r.minor]));
    }
    const effects = async (itemId: string) =>
        (await prisma.erpValueEntry.findMany({ where: { itemId }, orderBy: { entryNo: 'asc' } })).map((e) => `${e.effect} ${e.quantityDelta} ${e.valueDeltaMinor}`);

    async function tearDown(): Promise<void> {
        const q = { where: { tenantId: { in: world.tenants } } };
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.erpStockExportPart.deleteMany(q);
            await tx.erpStockExportFile.deleteMany(q);
            await tx.erpStockExport.deleteMany(q);
            await tx.erpCostHold.deleteMany(q);
            await tx.erpCostLayerMove.deleteMany(q);
            await tx.erpCostLayer.deleteMany(q);
            await tx.erpValueEntryLine.deleteMany(q);
            await tx.erpValueEntry.deleteMany(q);
            await tx.erpValueBatch.deleteMany(q);
            await tx.erpValuePool.deleteMany(q);
            await tx.erpCostAdjustmentLine.deleteMany(q);
            await tx.erpCostAdjustment.deleteMany(q);
            await tx.erpCostPolicy.deleteMany(q);
            await tx.erpItemCostClass.deleteMany(q);
            await tx.erpCostClass.deleteMany(q);
            await tx.erpWarehouseBook.deleteMany(q);
            await tx.erpCostingState.deleteMany(q);
        });
        await review.tearDown();
    }

    return { ...review, tearDown, month, bookId, account, policy, warehouse, run, prepare, adjust, received, sold, moved, arrived, worth, ledger, effects };
}
export type CostingWorld = Awaited<ReturnType<typeof costingWorld>>;
