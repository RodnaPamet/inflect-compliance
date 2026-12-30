/**
 * Whose a purchase order is, for the rule that somebody else approves it. The
 * usecases and the submit dialog ask this one function; it is a module of its
 * own because `purchasing.ts` hashes and so never reaches the browser.
 */

/**
 * Whether an order's content, as it stands, is this person's: they wrote it, or
 * they wrote its current revision. An edited order that does not say who edited
 * it is taken as theirs, so it is never approved on a guess.
 */
export function wrotePurchaseOrder(
    userId: string, order: { readonly createdByUserId: string; readonly revision: number; readonly revisedByUserId: string | null },
): boolean {
    return userId === order.createdByUserId || (order.revision > 1 && (order.revisedByUserId === null || order.revisedByUserId === userId));
}
