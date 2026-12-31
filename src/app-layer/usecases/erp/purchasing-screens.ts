/**
 * What the purchasing screens read beside the records themselves (Inflect
 * Business P25.3d1): the names a purchase order or a bill match only holds as
 * ids, who decides a submitted order, and which acts the server would take
 * from this reader now. No rule is made here. Each answer asks the same
 * question the act asks (`purchaseStepAllowed`, `billMatchDecisionAllowed`,
 * the module's keys, the second person, who writes the warehouse's stock), and
 * the act asks it again under its locks: a stale answer is refused there.
 *
 * Every read here goes through the usecase that owns the record first, so an
 * order or a match nobody may read is refused before anything is added to it.
 * People are named by id only; the screens resolve the names.
 *
 * @module usecases/erp/purchasing-screens
 */
import type { RequestContext } from '@/app-layer/types';
import { NotFoundError } from '@/lib/errors/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { permissionsForMembership } from '@/lib/permissions';
import { billMatchDecisionAllowed } from '@/lib/erp/bill-match';
import { billOrderNeed } from '@/lib/erp/bill-order-need';
import { wrotePurchaseOrder } from '@/lib/erp/purchase-author';
import { purchaseOrderLabel, purchaseStepAllowed } from '@/lib/erp/purchasing';
import { formatQuantity, quantityOf } from '@/lib/erp/quantity';
import { ERP_STOCK_WRITES_ACTIVE } from '@/lib/erp/stock-brake';
import { readModuleTaskInTx } from '@/app-layer/usecases/task-module';
import { seatedOf } from '@/lib/server/module-seat-people';
import { getErpBillMatch, listErpBillMatches, readOutdatedBillMatchesInTx, type ErpBillMatchListQuery, type ErpBillMatchView } from './bill-matches';
import { readOpenOrdersInTx } from './bill-order-needs';
import { ERP_BILLS_SOURCE_SYSTEM } from './document-posting';
import { assertErpInventory, assertErpInventoryPerson, holdsErpInventoryKey, holdsErpKey, isErpPerson, seesPurchasePrices } from './policy';
import { getErpPurchaseOrder, listErpPurchaseOrders, purchaseOrderIsMatchedInTx, type ErpPurchaseOrderListQuery, type ErpPurchaseOrderView } from './purchase-orders';
import { readOpenStockWindowInTx } from './stock-activations';

/** The most suppliers, warehouses and people a picker offers; the answer says when there are more. */
const SUPPLIERS_MAX = 500;
const WAREHOUSES_MAX = 200;
const MEMBERS_MAX = 500;
/** The most approved, unposted bills offered for matching, oldest due first. */
const BILLS_MAX = 200;

export type ErpPurchasingStockBlock = 'PAUSED' | 'FROZEN' | 'ARCHIVED' | 'EXTERNAL';

// ─── Names ────────────────────────────────────────────────────────────────

async function supplierNames(db: PrismaTx, ctx: RequestContext, ids: readonly string[]) {
    const rows = await db.erpSupplier.findMany({
        where: { tenantId: ctx.tenantId, id: { in: [...new Set(ids)] } }, take: SUPPLIERS_MAX,
        select: { id: true, supplierNumber: true, legalName: true },
    });
    return new Map(rows.map((r) => [r.id, r]));
}

async function warehouseNames(db: PrismaTx, ctx: RequestContext, ids: readonly string[]) {
    const rows = await db.erpWarehouse.findMany({
        where: { tenantId: ctx.tenantId, id: { in: [...new Set(ids)] } }, take: WAREHOUSES_MAX,
        select: { id: true, warehouseCode: true, warehouseLabel: true, status: true },
    });
    return new Map(rows.map((r) => [r.id, r]));
}

// ─── What the pages start from ────────────────────────────────────────────

/** A member who may act under one of the module's purchasing keys now. */
export interface ErpPurchasingPerson {
    id: string;
    label: string;
}

/**
 * The choices every purchasing page offers: suppliers and warehouses in use,
 * who may approve and who may buy (with a seat, where seats are counted), and what this reader may do at all. Read by
 * the pages on the server; it has no route.
 */
export async function readErpPurchasingDesk(ctx: RequestContext) {
    await assertErpInventory(ctx, 'view', 'ErpPurchaseOrder');
    const person = isErpPerson(ctx);
    return runInTenantContext(ctx, async (db) => {
        const suppliers = await db.erpSupplier.findMany({
            where: { tenantId: ctx.tenantId, status: 'ACTIVE' }, orderBy: [{ legalNameKey: 'asc' }, { id: 'asc' }], take: SUPPLIERS_MAX + 1,
            select: { id: true, supplierNumber: true, legalName: true, currency: true },
        });
        const warehouses = await db.erpWarehouse.findMany({
            where: { tenantId: ctx.tenantId, status: { not: 'ARCHIVED' } }, orderBy: [{ warehouseCode: 'asc' }], take: WAREHOUSES_MAX,
            select: { id: true, warehouseCode: true, warehouseLabel: true, status: true },
        });
        const members = await db.tenantMembership.findMany({
            where: { tenantId: ctx.tenantId, status: 'ACTIVE' }, orderBy: { createdAt: 'asc' }, take: MEMBERS_MAX,
            select: {
                userId: true, role: true, restrictedAccess: true, customRole: { select: { permissionsJson: true, baseRole: true } },
                user: { select: { name: true, email: true } },
            },
        });
        const seated = new Set(await seatedOf(db, ctx.tenantId, 'ERP', members.map((m) => m.userId)));
        const holding = (key: 'approve' | 'purchasing'): ErpPurchasingPerson[] => members
            .filter((m) => seated.has(m.userId))
            .filter((m) => permissionsForMembership(m).erp_inventory[key])
            .map((m) => ({ id: m.userId, label: m.user.name ?? m.user.email }))
            // Names are encrypted, so they are ordered here and not by the database.
            .sort((a, b) => a.label.localeCompare(b.label));
        return {
            userId: ctx.userId,
            can: {
                purchase: person && holdsErpInventoryKey(ctx, 'purchasing'),
                approve: person && holdsErpInventoryKey(ctx, 'approve'),
                manage: holdsErpInventoryKey(ctx, 'manage'),
            },
            suppliers: suppliers.slice(0, SUPPLIERS_MAX),
            moreSuppliers: suppliers.length > SUPPLIERS_MAX,
            warehouses,
            approvers: holding('approve'),
            buyers: holding('purchasing'),
        };
    });
}
export type ErpPurchasingDesk = Awaited<ReturnType<typeof readErpPurchasingDesk>>;

// ─── Purchase orders ──────────────────────────────────────────────────────

/** The workspace's orders, newest first, each with its supplier's and warehouse's name. */
export async function listErpPurchaseOrdersNamed(ctx: RequestContext, query: ErpPurchaseOrderListQuery = {}) {
    const page = await listErpPurchaseOrders(ctx, query);
    if (page.items.length === 0) return { items: [], nextCursor: page.nextCursor };
    const [suppliers, warehouses] = await runInTenantContext(ctx, async (db) => [
        await supplierNames(db, ctx, page.items.map((o) => o.supplierId)),
        await warehouseNames(db, ctx, page.items.map((o) => o.warehouseId)),
    ] as const);
    return {
        items: page.items.map((o) => ({ ...o, supplier: suppliers.get(o.supplierId) ?? null, warehouse: warehouses.get(o.warehouseId) ?? null })),
        nextCursor: page.nextCursor,
    };
}
export type ErpPurchaseOrderListRow = Awaited<ReturnType<typeof listErpPurchaseOrdersNamed>>['items'][number];

/** Whom the order's approval task waits for; null when the task is gone. */
async function approverOf(db: PrismaTx, ctx: RequestContext, taskId: string | null): Promise<string | null> {
    if (!taskId) return null;
    try {
        return (await readModuleTaskInTx(db, ctx, 'ERP', taskId)).assigneeUserId;
    } catch (error) {
        if (error instanceof NotFoundError) return null;
        throw error;
    }
}

/** Why goods do not move in this warehouse from ERP now; null when they may. */
async function stockBlockOf(db: PrismaTx, ctx: RequestContext, warehouse: { id: string; status: string } | null): Promise<ErpPurchasingStockBlock | null> {
    if (!ERP_STOCK_WRITES_ACTIVE) return 'PAUSED';
    if (warehouse?.status === 'FROZEN') return 'FROZEN';
    if (warehouse?.status !== 'ACTIVE') return 'ARCHIVED';
    return (await readOpenStockWindowInTx(db, ctx, warehouse.id))?.writer === 'ERP' ? null : 'EXTERNAL';
}

/** What this reader may do with the order now, as each act would decide it. */
function orderAffordances(ctx: RequestContext, order: ErpPurchaseOrderView, stockBlock: ErpPurchasingStockBlock | null, matched: boolean) {
    const person = isErpPerson(ctx);
    const buys = person && holdsErpInventoryKey(ctx, 'purchasing');
    const decides = person && holdsErpInventoryKey(ctx, 'approve');
    const moves = holdsErpInventoryKey(ctx, 'warehouse') && stockBlock === null;
    const arrived = order.lines.some((l) => quantityOf(l.receivedQuantity) > quantityOf('0'));
    const kept = order.lines.some((l) => quantityOf(l.receivedQuantity) > quantityOf(l.returnedQuantity));
    const wroteIt = wrotePurchaseOrder(ctx.userId, order) || order.submittedByUserId === ctx.userId;
    const receivable = order.status === 'APPROVED' || order.status === 'PARTIALLY_RECEIVED';
    return {
        edit: buys && purchaseStepAllowed('EDIT', order.status),
        submit: buys && purchaseStepAllowed('SUBMIT', order.status),
        approve: decides && !wroteIt && purchaseStepAllowed('APPROVE', order.status),
        sendBack: decides && purchaseStepAllowed('RETURN', order.status),
        cancel: buys && !arrived && !matched && purchaseStepAllowed('CANCEL', order.status),
        close: buys && purchaseStepAllowed('CLOSE', order.status),
        receive: moves && receivable,
        returnGoods: moves && kept,
    };
}

/**
 * One order as its sheet shows it: the order, its supplier, warehouse and
 * items by name, whom it waits for, why goods cannot move, and what this
 * reader may do.
 */
export async function getErpPurchaseOrderForDesk(ctx: RequestContext, orderId: string) {
    const order = await getErpPurchaseOrder(ctx, orderId);
    return runInTenantContext(ctx, async (db) => {
        const supplier = (await supplierNames(db, ctx, [order.supplierId])).get(order.supplierId) ?? null;
        const warehouse = (await warehouseNames(db, ctx, [order.warehouseId])).get(order.warehouseId) ?? null;
        const items = await db.erpItem.findMany({
            where: { tenantId: ctx.tenantId, id: { in: order.lines.map((l) => l.itemId) } }, take: order.lines.length,
            select: {
                id: true, sku: true, itemLabel: true, unit: { select: { id: true, unitCode: true, quantityDecimals: true } },
                stockRule: { select: { tracking: true, expiryTracked: true } },
            },
        });
        const units = await db.erpUnit.findMany({
            where: { tenantId: ctx.tenantId, unitCode: { in: order.lines.map((l) => l.unitCode) } }, take: order.lines.length,
            select: { id: true, unitCode: true },
        });
        const itemOf = new Map(items.map((i) => [i.id, i]));
        const unitOf = new Map(units.map((u) => [u.unitCode, u.id]));
        const stockBlock = await stockBlockOf(db, ctx, warehouse);
        return {
            ...order,
            supplier, warehouse,
            /** The person asked to approve it, while it waits for them. */
            approverUserId: order.status === 'SUBMITTED' ? await approverOf(db, ctx, order.approvalTaskId) : null,
            stockBlock,
            lines: order.lines.map((l) => {
                const item = itemOf.get(l.itemId);
                return {
                    ...l,
                    unitId: unitOf.get(l.unitCode) ?? null,
                    /** Received, less what went back to the supplier. */
                    keptQuantity: formatQuantity(quantityOf(l.receivedQuantity) - quantityOf(l.returnedQuantity)),
                    item: {
                        sku: item?.sku ?? l.itemId, itemLabel: item?.itemLabel ?? l.itemId, unit: item?.unit ?? null,
                        tracking: item?.stockRule?.tracking ?? 'NONE', expiryTracked: item?.stockRule?.expiryTracked ?? false,
                    },
                };
            }),
            can: orderAffordances(ctx, order, stockBlock, await purchaseOrderIsMatchedInTx(db, ctx, order.id)),
        };
    });
}
export type ErpPurchaseOrderDeskView = Awaited<ReturnType<typeof getErpPurchaseOrderForDesk>>;

// ─── Bills and their matches ──────────────────────────────────────────────

async function billsNamed(db: PrismaTx, ctx: RequestContext, billIds: readonly string[]) {
    const bills = await db.erpSupplierBill.findMany({
        where: { tenantId: ctx.tenantId, id: { in: [...new Set(billIds)] } }, take: Math.max(billIds.length, 1),
        select: { id: true, bookId: true, supplierId: true, billNumber: true, documentDay: true, dueDay: true, journalId: true },
    });
    const suppliers = await supplierNames(db, ctx, bills.map((b) => b.supplierId));
    return new Map(bills.map((b) => [b.id, { ...b, supplier: suppliers.get(b.supplierId) ?? null }]));
}

/** The bills among these that are in the ledger, or on their way into it: their match is settled. */
async function postedBills(db: PrismaTx, ctx: RequestContext, bills: ReadonlyArray<{ id: string; bookId: string; journalId: string | null }>): Promise<Set<string>> {
    const events = bills.length === 0 ? [] : await db.erpSourceEvent.findMany({
        where: {
            tenantId: ctx.tenantId, bookId: { in: [...new Set(bills.map((b) => b.bookId))] }, sourceSystem: ERP_BILLS_SOURCE_SYSTEM,
            sourceId: { in: bills.map((b) => b.id) }, journal: { status: { not: 'DISCARDED' } },
        },
        select: { sourceId: true }, take: bills.length * 4,
    });
    return new Set([...bills.filter((b) => b.journalId !== null).map((b) => b.id), ...events.map((e) => e.sourceId)]);
}

/** Matches in force, newest first, each with its bill's number, its order's and the supplier's name. */
export async function listErpBillMatchesNamed(ctx: RequestContext, query: ErpBillMatchListQuery = {}) {
    const page = await listErpBillMatches(ctx, query);
    if (page.items.length === 0) return { items: [], nextCursor: page.nextCursor };
    return runInTenantContext(ctx, async (db) => {
        const bills = await billsNamed(db, ctx, page.items.map((m) => m.billId));
        const posted = await postedBills(db, ctx, [...bills.values()]);
        const outdated = await readOutdatedBillMatchesInTx(db, ctx, page.items.map((m) => m.billId));
        const orders = await db.erpPurchaseOrder.findMany({
            where: { tenantId: ctx.tenantId, id: { in: page.items.map((m) => m.purchaseOrderId) } }, take: page.items.length,
            select: { id: true, orderNumber: true },
        });
        const labelOf = new Map(orders.map((o) => [o.id, purchaseOrderLabel(o.orderNumber)]));
        return {
            items: page.items.map((m) => ({
                ...m,
                billNumber: bills.get(m.billId)?.billNumber ?? null,
                supplier: bills.get(m.billId)?.supplier ?? null,
                posted: posted.has(m.billId),
                /** Goods it was judged on have left the order since: the bill does not post until it is matched again. */
                outdated: m.live && !posted.has(m.billId) && outdated.has(m.billId),
                orderLabel: labelOf.get(m.purchaseOrderId) ?? null,
            })),
            nextCursor: page.nextCursor,
        };
    });
}
export type ErpBillMatchListRow = Awaited<ReturnType<typeof listErpBillMatchesNamed>>['items'][number];

/** What this reader may do with the match now, as each act would decide it. */
function matchAffordances(ctx: RequestContext, match: ErpBillMatchView, posted: boolean) {
    const person = isErpPerson(ctx);
    const open = match.live && !posted;
    const decides = person && open && holdsErpInventoryKey(ctx, 'approve');
    return {
        accept: decides && match.proposedByUserId !== ctx.userId && billMatchDecisionAllowed('ACCEPT', match.state),
        dispute: decides && billMatchDecisionAllowed('DISPUTE', match.state),
        /** An accepted match is disputed first. */
        rematch: person && open && holdsErpInventoryKey(ctx, 'purchasing') && match.state !== 'ACCEPTED',
    };
}

/** One match as its sheet shows it: its lines by item, its bill, and what this reader may do. */
export async function getErpBillMatchForDesk(ctx: RequestContext, matchId: string) {
    const match = await getErpBillMatch(ctx, matchId);
    return runInTenantContext(ctx, async (db) => {
        const bill = (await billsNamed(db, ctx, [match.billId])).get(match.billId) ?? null;
        const posted = bill !== null && (await postedBills(db, ctx, [bill])).has(bill.id);
        const outdated = match.live && !posted && (await readOutdatedBillMatchesInTx(db, ctx, [match.billId])).has(match.billId);
        const orderLines = await db.erpPurchaseOrderLine.findMany({
            where: { tenantId: ctx.tenantId, id: { in: match.lines.map((l) => l.purchaseOrderLineId) } }, take: match.lines.length,
            select: { id: true, itemId: true },
        });
        const items = await db.erpItem.findMany({
            where: { tenantId: ctx.tenantId, id: { in: orderLines.map((l) => l.itemId) } }, take: match.lines.length,
            select: { id: true, sku: true, itemLabel: true, unit: { select: { unitCode: true } } },
        });
        const itemOf = new Map(items.map((i) => [i.id, i]));
        const itemOfLine = new Map(orderLines.map((l) => [l.id, itemOf.get(l.itemId) ?? null]));
        return {
            ...match,
            supplier: bill?.supplier ?? null,
            dueDay: bill?.dueDay?.toISOString().slice(0, 10) ?? null,
            posted,
            outdated,
            lines: match.lines.map((l) => ({ ...l, item: itemOfLine.get(l.purchaseOrderLineId) ?? null })),
            can: matchAffordances(ctx, match, posted),
        };
    });
}
export type ErpBillMatchDeskView = Awaited<ReturnType<typeof getErpBillMatchForDesk>>;

/**
 * The bills that would not post now because their supplier has an open order
 * (P25.3f): each with those orders, what was said about it, and what this
 * reader may do. A bill whose match is held is not here; it waits in the
 * matches' own list. Oldest due first, among the first bills read.
 */
export async function listErpBillsWaitingForOrder(ctx: RequestContext) {
    await assertErpInventory(ctx, 'view', 'ErpSupplierBill');
    const person = isErpPerson(ctx);
    const buys = person && holdsErpInventoryKey(ctx, 'purchasing');
    const states = person && holdsErpKey(ctx, 'accounting_manage');
    const decides = person && holdsErpInventoryKey(ctx, 'approve');
    const pricesShown = seesPurchasePrices(ctx);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.erpSupplierBill.findMany({
            where: { tenantId: ctx.tenantId, status: 'APPROVED', journalId: null }, orderBy: [{ dueDay: 'asc' }, { id: 'asc' }], take: BILLS_MAX + 1,
            select: { id: true, bookId: true, journalId: true, supplierId: true, billNumber: true, dueDay: true, currency: true, netMinor: true },
        });
        const bills = rows.slice(0, BILLS_MAX);
        const ids = bills.map((b) => b.id);
        const openOrders = await readOpenOrdersInTx(db, ctx, bills.map((b) => b.supplierId));
        const matched = new Set((await db.erpBillMatch.findMany({
            where: { tenantId: ctx.tenantId, live: true, billId: { in: ids } }, take: BILLS_MAX, select: { billId: true },
        })).map((m) => m.billId));
        const statements = new Map((await db.erpBillOrderStatement.findMany({
            where: { tenantId: ctx.tenantId, billId: { in: ids } }, take: BILLS_MAX,
            select: { billId: true, reasonCode: true, orderStatementNote: true, statedByUserId: true, confirmedByUserId: true, version: true },
        })).map((s) => [s.billId, s]));
        const posted = await postedBills(db, ctx, bills);
        const waiting = bills.filter((b) => !matched.has(b.id) && !posted.has(b.id)).flatMap((b) => {
            const statement = statements.get(b.id) ?? null;
            const open = openOrders(b.supplierId, b.currency);
            const need = billOrderNeed({ openOrders: open.total, matchState: null, statement });
            return need === 'NONE' ? [] : [{ bill: b, statement, open, need }];
        });
        const suppliers = await supplierNames(db, ctx, waiting.map((w) => w.bill.supplierId));
        return {
            items: waiting.map(({ bill, statement, open, need }) => ({
                id: bill.id, billNumber: bill.billNumber, supplier: suppliers.get(bill.supplierId) ?? null, dueDay: bill.dueDay?.toISOString().slice(0, 10) ?? null,
                currency: bill.currency, pricesShown, netMinor: pricesShown ? bill.netMinor : null, need,
                orders: open.orders, orderCount: open.total,
                statement: statement && {
                    reasonCode: statement.reasonCode, statedByUserId: statement.statedByUserId, version: statement.version,
                    /** What OTHER means, for whoever states or decides. */
                    note: states || decides ? statement.orderStatementNote : null,
                },
                can: {
                    compare: buys,
                    state: states && statement === null,
                    confirm: decides && need === 'CONFIRM' && statement?.statedByUserId !== ctx.userId,
                },
            })),
            /** More approved bills are unposted than were read. */
            more: rows.length > bills.length,
        };
    });
}
export type ErpBillsWaiting = Awaited<ReturnType<typeof listErpBillsWaitingForOrder>>;
export type ErpBillWaiting = ErpBillsWaiting['items'][number];

/**
 * The bills a match can be proposed for: approved, not in the ledger, and not
 * already accepted. Under the buyer's key, because the bills' own list is an
 * accountant's: a buyer sees what a match needs of a bill and nothing of its
 * file, its bank account or its postings.
 */
export async function listErpBillsToMatch(ctx: RequestContext) {
    await assertErpInventoryPerson(ctx, 'purchasing', 'ErpSupplierBill');
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.erpSupplierBill.findMany({
            where: { tenantId: ctx.tenantId, status: 'APPROVED', journalId: null }, orderBy: [{ dueDay: 'asc' }, { id: 'asc' }], take: BILLS_MAX + 1,
            select: { id: true, bookId: true, journalId: true, supplierId: true, billNumber: true, documentDay: true, dueDay: true, currency: true, netMinor: true },
        });
        const bills = rows.slice(0, BILLS_MAX);
        const posted = await postedBills(db, ctx, bills);
        const suppliers = await supplierNames(db, ctx, bills.map((b) => b.supplierId));
        const matches = await db.erpBillMatch.findMany({
            where: { tenantId: ctx.tenantId, live: true, billId: { in: bills.map((b) => b.id) } }, take: BILLS_MAX,
            select: { id: true, billId: true, revision: true, state: true, purchaseOrderId: true },
        });
        const matchOf = new Map(matches.map((m) => [m.billId, m]));
        return {
            items: bills
                .filter((b) => !posted.has(b.id) && matchOf.get(b.id)?.state !== 'ACCEPTED')
                .map((b) => ({
                    id: b.id, billNumber: b.billNumber, supplierId: b.supplierId, supplier: suppliers.get(b.supplierId) ?? null,
                    documentDay: b.documentDay?.toISOString().slice(0, 10) ?? null, dueDay: b.dueDay?.toISOString().slice(0, 10) ?? null,
                    currency: b.currency, netMinor: b.netMinor, match: matchOf.get(b.id) ?? null,
                })),
            /** Older bills are offered first; more wait than one answer holds. */
            more: rows.length > bills.length,
        };
    });
}
export type ErpBillToMatch = Awaited<ReturnType<typeof listErpBillsToMatch>>['items'][number];
