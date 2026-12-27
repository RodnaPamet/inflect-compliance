/**
 * How an accepted quote reaches finance in a workspace (Inflect Business
 * P10.1): its ORDER POLICY, and what a revision's sales order says about
 * offering it. Read by the finance queue's offer (`invoice-intents.ts`) and by
 * the orders themselves (`orders.ts`), so neither imports the other.
 *
 * DIRECT: an accepted revision is offered straight to finance, unless it has
 * an order that is not confirmed yet (a draft) or its only order was
 * cancelled. ORDER_REQUIRED: only once a sales order for it is confirmed.
 * Either way the revision has ONE invoice intent, whichever path made it
 * (the database holds the same rules: trigger `crm_invoice_intent_order_guard`).
 */
import type { CrmOrderPolicy, CrmSalesOrderStatus } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';

export const CRM_ORDER_POLICIES = ['DIRECT', 'ORDER_REQUIRED'] as const satisfies readonly CrmOrderPolicy[];

/** An order that is not cancelled: at most one per revision (partial unique). */
export const CRM_LIVE_ORDER_STATUSES = ['DRAFT', 'CONFIRMED', 'PARTIALLY_FULFILLED', 'FULFILLED'] as const satisfies readonly CrmSalesOrderStatus[];
/** An order whose customer confirmed it: the order path's finance offer takes it. */
export const CRM_CONFIRMED_ORDER_STATUSES = ['CONFIRMED', 'PARTIALLY_FULFILLED', 'FULFILLED'] as const satisfies readonly CrmSalesOrderStatus[];
/** An order still waiting on something: reviewed before the policy changes. */
export const CRM_OPEN_ORDER_STATUSES = ['DRAFT', 'CONFIRMED', 'PARTIALLY_FULFILLED'] as const satisfies readonly CrmSalesOrderStatus[];

/** Why the order path keeps a revision from finance. */
export type CrmOrderExclusion = 'ORDER_REQUIRED' | 'ORDER_NOT_CONFIRMED' | 'ORDER_CANCELLED';

export const CRM_ORDER_EXCLUSIONS: readonly CrmOrderExclusion[] = ['ORDER_REQUIRED', 'ORDER_NOT_CONFIRMED', 'ORDER_CANCELLED'];

export const ORDER_EXCLUSION_MESSAGE: Record<CrmOrderExclusion, string> = {
    ORDER_REQUIRED: 'This workspace hands quotes to finance through a confirmed sales order: open one and record the customer’s confirmation first.',
    ORDER_NOT_CONFIRMED: 'The quote’s sales order is not confirmed yet: record the customer’s confirmation first.',
    ORDER_CANCELLED: 'The quote’s sales order was cancelled: open a new order if the customer orders after all.',
};

/** `SO-0001`. */
export function salesOrderReference(orderNumber: number): string {
    return `SO-${String(orderNumber).padStart(4, '0')}`;
}

/** The workspace's policy, DIRECT until a sales manager changes it. */
export async function readOrderPolicyInTx(db: PrismaTx, tenantId: string): Promise<CrmOrderPolicy> {
    const row = await db.crmOrderSettings.findFirst({ where: { tenantId }, select: { orderPolicy: true } });
    return row?.orderPolicy ?? 'DIRECT';
}

/** The revision's order that is not cancelled, if any. */
export function readLiveOrderInTx(db: PrismaTx, tenantId: string, revisionId: string) {
    return db.crmSalesOrder.findFirst({
        where: { tenantId, revisionId, status: { in: [...CRM_LIVE_ORDER_STATUSES] } },
        select: { id: true, orderNumber: true, status: true, version: true, customerReference: true, confirmedAt: true },
    });
}

/**
 * Why the order path keeps a revision from finance now, or null, from rows
 * already read: a draft order waits for its confirmation; with no live order,
 * a workspace that requires orders refuses, and a cancelled order is not
 * bypassed by a direct offer. The one place the rule is written: the offer
 * reads one revision for it, the evidence chain a list of them.
 */
export function orderExclusionOf(
    policy: CrmOrderPolicy,
    live: { status: CrmSalesOrderStatus } | null,
    hasCancelled: boolean,
): CrmOrderExclusion | null {
    if (live) return live.status === 'DRAFT' ? 'ORDER_NOT_CONFIRMED' : null;
    if (policy === 'ORDER_REQUIRED') return 'ORDER_REQUIRED';
    return hasCancelled ? 'ORDER_CANCELLED' : null;
}

/** `orderExclusionOf` for one revision, read now. */
export async function orderExclusionInTx(db: PrismaTx, tenantId: string, revisionId: string): Promise<CrmOrderExclusion | null> {
    const live = await readLiveOrderInTx(db, tenantId, revisionId);
    if (live) return orderExclusionOf('DIRECT', live, false);
    const cancelled = await db.crmSalesOrder.findFirst({
        where: { tenantId, revisionId, status: 'CANCELLED' },
        select: { id: true },
    });
    return orderExclusionOf(await readOrderPolicyInTx(db, tenantId), null, cancelled !== null);
}

/**
 * The order refusal the database raised for an intent insert, if that is
 * what an error is: a policy changed between the usecase's check and its
 * write. The usecase reports it as the exclusion, never as a failure.
 */
export function orderExclusionOfDbError(err: unknown): CrmOrderExclusion | null {
    const text = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
    if (text.includes('CRM_INVOICE_INTENT_ORDER_REQUIRED')) return 'ORDER_REQUIRED';
    if (text.includes('CRM_INVOICE_INTENT_ORDER_NOT_CONFIRMED')) return 'ORDER_NOT_CONFIRMED';
    if (text.includes('CRM_INVOICE_INTENT_ORDER_CANCELLED')) return 'ORDER_CANCELLED';
    return null;
}
