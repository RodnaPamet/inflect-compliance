/**
 * Whether a supplier's bill waits for its purchase order (Inflect Business
 * P25.3f). The rule is `lib/erp/bill-order-need.ts`; this is its one read, and
 * the question a posting asks.
 *
 * The gate is the posting, where a held match refuses too, and not the bill's
 * approval: an approval says the bill is right and owed, a match needs an
 * approved bill to compare, and goods may arrive between the two. It is asked
 * under the book's lock (which a match and a statement of the bill take) and
 * then the supplier's (which an order takes as it opens, by trigger), so an
 * order is open before the posting asks or opens after it. The database
 * refuses the same posting for any writer.
 *
 * @module usecases/erp/bill-order-needs
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError } from '@/lib/errors/types';
import { ERP_BILL_MATCH_SETTLED, openOrderReasons, statementStands, type ErpOpenOrderReason } from '@/lib/erp/bill-order-need';
import { purchaseOrderLabel } from '@/lib/erp/purchasing';

/** The most open orders named for one bill, oldest first; the answer says how many there are. */
const ORDERS_NAMED_MAX = 10;

export interface ErpOpenOrder {
    id: string;
    label: string;
    status: string;
    reasons: ErpOpenOrderReason[];
}
export interface ErpOpenOrders {
    orders: ErpOpenOrder[];
    total: number;
}
const NONE: ErpOpenOrders = { orders: [], total: 0 };

/**
 * The open orders of these suppliers, asked for by supplier and currency. The
 * caller bounds the suppliers it names.
 */
export async function readOpenOrdersInTx(db: PrismaTx, ctx: RequestContext, supplierIds: readonly string[]) {
    const suppliers = [...new Set(supplierIds)];
    const rows = suppliers.length === 0 ? [] : await db.$queryRawUnsafe<
        { id: string; orderNumber: number; supplierId: string; currency: string; status: string; goodsUnbilled: boolean; total: number }[]
    >(
        `SELECT * FROM (
             SELECT o.*, row_number() OVER (PARTITION BY o."supplierId", o."currency" ORDER BY o."orderNumber") AS place,
                    (count(*) OVER (PARTITION BY o."supplierId", o."currency"))::int AS "total"
               FROM erp_open_purchase_orders($1, $2::text[]) o) named
          WHERE place <= ${ORDERS_NAMED_MAX} ORDER BY "orderNumber"`,
        ctx.tenantId, suppliers,
    );
    const found = new Map<string, ErpOpenOrders>();
    for (const r of rows) {
        const key = `${r.supplierId}|${r.currency}`;
        const entry = found.get(key) ?? { orders: [], total: r.total };
        entry.orders.push({ id: r.id, label: purchaseOrderLabel(r.orderNumber), status: r.status, reasons: openOrderReasons(r) });
        found.set(key, entry);
    }
    return (supplierId: string, currency: string | null): ErpOpenOrders => found.get(`${supplierId}|${currency}`) ?? NONE;
}

/**
 * Refuse a posting while the bill's supplier has an open order and nobody
 * settled a match of the bill or said it is not for one. Asked before anything
 * is written, inside the posting's transaction and after its book's lock.
 */
export async function assertBillNeedsNoMatch(
    db: PrismaTx, ctx: RequestContext, bill: { id: string; supplierId: string; currency: string | null },
): Promise<void> {
    const settled = await db.erpBillMatch.findFirst({
        where: { tenantId: ctx.tenantId, billId: bill.id, live: true, state: { in: [...ERP_BILL_MATCH_SETTLED] } }, select: { id: true },
    });
    if (settled) return;
    const statement = await db.erpBillOrderStatement.findFirst({
        where: { tenantId: ctx.tenantId, billId: bill.id }, select: { id: true, reasonCode: true, confirmedByUserId: true },
    });
    if (statement && statementStands(statement)) return;

    await db.$executeRawUnsafe('SELECT erp_lock_supplier_orders($1, $2)', ctx.tenantId, bill.supplierId);
    const open = (await readOpenOrdersInTx(db, ctx, [bill.supplierId]))(bill.supplierId, bill.currency);
    if (open.total === 0) return;
    const labels = open.orders.map((o) => o.label).join(', ');
    const details = {
        reason: 'ERP_BILL_NEEDS_MATCH', billId: bill.id, orders: open.orders.map(({ id, label }) => ({ id, label })), orderCount: open.total,
        waitsFor: statement ? 'CONFIRM' : 'MATCH_OR_STATE',
    };
    if (statement) {
        throw new ConflictError(`Open purchase orders of this supplier: ${labels}. A second person confirms that the bill is not for goods on an order before it is posted.`, details);
    }
    throw new ConflictError(`Open purchase orders of this supplier: ${labels}. Compare the bill with an order, or state that it is not for goods on an order, before it is posted.`, details);
}
