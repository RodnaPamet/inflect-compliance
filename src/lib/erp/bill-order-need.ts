/**
 * When a supplier's bill waits for its purchase order (Inflect Business
 * P25.3f), pure. The owner's decision (2026-12-22): a bill is matched first
 * when its supplier has an open order; any other bill, such as rent, posts as
 * it did.
 *
 * An order is OPEN for a bill when it is the same supplier's, in the bill's
 * currency, and either
 *
 * - goods are still expected on it (APPROVED, PARTIALLY_RECEIVED), or
 * - goods were received and kept that no settled match has billed, whatever
 *   came of the order afterwards (RECEIVED, CLOSED too).
 *
 * A draft, submitted or cancelled order is never open, nor is a received or
 * closed one with nothing left to bill. A held match (BLOCKED, DISPUTED) has
 * settled nothing, so what it asks for still counts as not billed.
 *
 * Two supplier records for one company cannot be told apart from two
 * companies: an order under the other record is not found.
 *
 * Client-safe: no server import. The database function
 * `erp_open_purchase_orders` and the posting trigger hold the same rule.
 *
 * @module lib/erp/bill-order-need
 */

/** The match states that let a bill post, and the only ones that bill an order's goods. */
export const ERP_BILL_MATCH_SETTLED = ['MATCHED', 'WITHIN_TOLERANCE', 'ACCEPTED'] as const;

/** Why a bill is not for goods on an order, a closed list (a CHECK holds the same). */
export const ERP_BILL_ORDER_STATEMENT_CODES = ['SERVICE', 'RENT_OR_UTILITIES', 'GOODS_NOT_ORDERED', 'OTHER'] as const;
export type ErpBillOrderStatementCode = (typeof ERP_BILL_ORDER_STATEMENT_CODES)[number];

/** The reasons a second person confirms, so nobody passes their own unordered goods. */
export const ERP_BILL_STATEMENT_SECOND_PERSON_CODES: readonly ErpBillOrderStatementCode[] = ['GOODS_NOT_ORDERED', 'OTHER'];

/** The most a statement's own words may hold. */
export const ERP_BILL_STATEMENT_WORDS_MAX = 500;

export function statementNeedsSecondPerson(code: string): boolean {
    return (ERP_BILL_STATEMENT_SECOND_PERSON_CODES as readonly string[]).includes(code);
}

/** Whether a statement lets its bill post: made, and confirmed where its reason asks for it. */
export function statementStands(statement: { readonly reasonCode: string; readonly confirmedByUserId: string | null }): boolean {
    return !statementNeedsSecondPerson(statement.reasonCode) || statement.confirmedByUserId !== null;
}

export type ErpOpenOrderReason = 'EXPECTED' | 'UNBILLED';

const EXPECTING: readonly string[] = ['APPROVED', 'PARTIALLY_RECEIVED'];
const BILLABLE: readonly string[] = [...EXPECTING, 'RECEIVED', 'CLOSED'];

/** Why an order is open; an empty answer is an order no bill waits for. */
export function openOrderReasons(order: { readonly status: string; readonly goodsUnbilled: boolean }): ErpOpenOrderReason[] {
    return [
        ...(EXPECTING.includes(order.status) ? ['EXPECTED' as const] : []),
        ...(order.goodsUnbilled && BILLABLE.includes(order.status) ? ['UNBILLED' as const] : []),
    ];
}

export type ErpBillNeedOutcome =
    /** Nothing is asked of it: no open order, or already settled or explained. */
    | 'NONE'
    /** Compare it with an order, or say it is not for one. */
    | 'MATCH_OR_STATE'
    /** It was said not to be for an order, and a second person confirms that. */
    | 'CONFIRM';

/**
 * What a bill waits for before it posts, on this rule alone. A bill whose
 * match is held waits for that review instead, which is asked first.
 */
export function billOrderNeed(facts: {
    readonly openOrders: number;
    readonly matchState: string | null;
    readonly statement: { readonly reasonCode: string; readonly confirmedByUserId: string | null } | null;
}): ErpBillNeedOutcome {
    if (facts.openOrders === 0) return 'NONE';
    if (facts.matchState !== null) return (ERP_BILL_MATCH_SETTLED as readonly string[]).includes(facts.matchState) ? 'NONE' : 'MATCH_OR_STATE';
    if (facts.statement === null) return 'MATCH_OR_STATE';
    return statementStands(facts.statement) ? 'NONE' : 'CONFIRM';
}
