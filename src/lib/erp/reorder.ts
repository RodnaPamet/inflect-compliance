/**
 * Reorder rules and proposals (Inflect Business P25.1c), pure: whether an item
 * is running low in a warehouse, and how much of it to buy then.
 *
 * What counts as there is what is AVAILABLE now (on hand, less what is
 * reserved, in quarantine or expired) plus what is on its way to that
 * warehouse: what approved purchase orders will still bring, and what
 * transfers from other warehouses carry, less units reported missing.
 * Quantities are canonical decimal text of the item's base unit, computed in
 * millionths; nothing here reads a database or a clock.
 *
 * @module lib/erp/reorder
 */
import { formatQuantity, QUANTITY_DECIMALS, quantityInRange, quantityOf, type UnitRatio } from './quantity';

export const ERP_REORDER_PROPOSAL_STATUSES = ['OPEN', 'ORDERED', 'DISMISSED'] as const;
export type ErpReorderProposalStatusCode = (typeof ERP_REORDER_PROPOSAL_STATUSES)[number];

/** Why a proposal is dismissed, a closed list (a CHECK holds the same). */
export const ERP_REORDER_DISMISS_CODES = ['NOT_NEEDED', 'ORDERED_ELSEWHERE', 'ITEM_DISCONTINUED', 'RULE_WRONG', 'OTHER'] as const;
export type ErpReorderDismissCode = (typeof ERP_REORDER_DISMISS_CODES)[number];

/** `7` → `RP-0007`, as a proposal is shown. */
export function reorderProposalLabel(proposalNumber: number): string {
    return `RP-${String(proposalNumber).padStart(4, '0')}`;
}

const ZERO = BigInt(0);
const ONE = BigInt(1);
const TEN = BigInt(10);

export interface ReorderRuleFigures {
    readonly reorderPoint: string;
    readonly reorderQuantity: string;
}

export interface ReorderStockFigures {
    readonly available: string;
    /** Not here yet: on approved orders, or sent from another warehouse. */
    readonly inbound: string;
}

/** Whether what is there and on its way is at or below the reorder point. */
export function reorderNeeded(rule: ReorderRuleFigures, stock: ReorderStockFigures): boolean {
    return quantityOf(stock.available) + quantityOf(stock.inbound) <= quantityOf(rule.reorderPoint);
}

/** The unit a supplier sells the item in, and the least it sells. */
export interface ReorderPurchaseUnit {
    /** One purchase unit is `numerator / denominator` base units. */
    readonly ratio: UnitRatio;
    readonly unitDecimals: number;
    readonly baseDecimals: number;
    /** The supplier's smallest order, in the purchase unit. */
    readonly minQuantity: string;
}

export interface ReorderQuantity {
    /** In the purchase unit. */
    readonly orderQuantity: string;
    /** The same, in the item's base unit. */
    readonly baseQuantity: string;
}

/** The smallest step of a figure that keeps `decimals` decimals, in millionths. */
function stepOf(decimals: number): bigint {
    return decimals >= QUANTITY_DECIMALS ? ONE : TEN ** BigInt(QUANTITY_DECIMALS - decimals);
}

function gcd(a: bigint, b: bigint): bigint {
    return b === ZERO ? a : gcd(b, a % b);
}

function ceilDivide(a: bigint, b: bigint): bigint {
    return (a + b - ONE) / b;
}

/**
 * How much to buy: at least the rule's quantity and at least the supplier's
 * minimum, rounded UP to the smallest quantity the purchase unit can be
 * ordered in that is also exact in the base unit. `null` where no such
 * quantity can be stored. A box of twelve and a rule of thirty pieces is three
 * boxes, thirty-six pieces.
 */
export function reorderQuantityFor(ruleQuantity: string, unit: ReorderPurchaseUnit): ReorderQuantity | null {
    const numerator = BigInt(unit.ratio.numerator);
    const denominator = BigInt(unit.ratio.denominator);
    const unitStep = stepOf(unit.unitDecimals);
    // How many of the unit's smallest steps make a whole number of the base unit's.
    const wanted = denominator * stepOf(unit.baseDecimals);
    const orderStep = unitStep * (wanted / gcd(unitStep * numerator, wanted));
    const baseStep = (orderStep * numerator) / denominator;
    const forRule = ceilDivide(quantityOf(ruleQuantity), baseStep);
    const forMinimum = ceilDivide(quantityOf(unit.minQuantity), orderStep);
    const steps = [forRule, forMinimum, ONE].reduce((most, n) => (n > most ? n : most));
    const order = steps * orderStep;
    const base = steps * baseStep;
    if (!quantityInRange(order) || !quantityInRange(base)) return null;
    return { orderQuantity: formatQuantity(order), baseQuantity: formatQuantity(base) };
}
