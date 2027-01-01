/**
 * The words of stock costing (Inflect Business P26), shared by the server, the
 * database guards (which spell the same values in CHECKs) and the screens.
 * Pure and client-safe.
 */

export const ERP_COST_METHODS = ['WEIGHTED_AVERAGE', 'FIFO'] as const;
export type ErpCostMethod = (typeof ERP_COST_METHODS)[number];

/** What a value entry says happened. */
export const ERP_VALUE_EFFECTS = [
    'OPENING', 'RECEIPT', 'ISSUE', 'CUSTOMER_RETURN', 'SUPPLIER_RETURN', 'TRANSFER_OUT', 'TRANSFER_IN', 'COUNT_GAIN', 'COUNT_LOSS', 'UNDO',
    'BILL_CLEARING', 'BILL_VARIANCE', 'BILL_UNDONE', 'LANDED_COST', 'WRITE_DOWN', 'WRITE_UP', 'SETTLEMENT', 'METHOD_CHANGE',
] as const;
export type ErpValueEffect = (typeof ERP_VALUE_EFFECTS)[number];

/** Which account of the policy, or which other account, a line of an entry is. */
export const ERP_VALUE_ROLES = ['INVENTORY', 'TRANSIT', 'RECEIVED', 'COST_OF_SALES', 'GAIN', 'LOSS', 'WRITE_DOWN', 'OTHER'] as const;
export type ErpValueRole = (typeof ERP_VALUE_ROLES)[number];

/** Why a movement, or an opening quantity, cannot be valued yet. */
export const ERP_COST_HOLD_CODES = [
    'OPENING_COST', 'COST_UNKNOWN', 'OTHER_CURRENCY', 'SALE_NOT_COSTED', 'TRANSFER_NOT_COSTED', 'BEHIND', 'NO_POLICY', 'NO_OPEN_MONTH', 'VALUE_TOO_LARGE',
] as const;
export type ErpCostHoldCode = (typeof ERP_COST_HOLD_CODES)[number];

/** Holds a person ends by stating what the goods cost. */
export const ERP_STATED_HOLD_CODES: readonly ErpCostHoldCode[] = ['OPENING_COST', 'COST_UNKNOWN', 'OTHER_CURRENCY'];

export const ERP_ADJUSTMENT_KINDS = ['STATED_COST', 'LANDED_COST', 'WRITE_DOWN', 'WRITE_UP', 'SETTLEMENT'] as const;
export type ErpAdjustmentKind = (typeof ERP_ADJUSTMENT_KINDS)[number];

/** Why a person states a cost: a closed list, so no free text enters the books. */
export const ERP_ADJUSTMENT_CAUSES: Readonly<Record<ErpAdjustmentKind, readonly string[]>> = {
    STATED_COST: ['OPENING_BALANCE', 'RECEIPT_WITHOUT_ORDER', 'FOREIGN_CURRENCY', 'FOUND_GOODS', 'RETURN_WITHOUT_COST'],
    LANDED_COST: ['FREIGHT', 'CUSTOMS_DUTY', 'INSURANCE', 'HANDLING', 'NON_DEDUCTIBLE_VAT', 'OTHER_ACQUISITION_COST'],
    WRITE_DOWN: ['DAMAGED', 'SLOW_MOVING', 'PRICE_FALL', 'EXPIRING'],
    WRITE_UP: ['PRICE_RECOVERED', 'WRITTEN_DOWN_IN_ERROR'],
    SETTLEMENT: ['SUPPLIER_CREDIT', 'NEVER_BILLED', 'ROUNDING'],
};

export const ERP_SHARE_BASES = ['VALUE', 'QUANTITY'] as const;
export type ErpShareBasis = (typeof ERP_SHARE_BASES)[number];

export const ERP_ADJUSTMENT_TARGETS = ['HOLD', 'RECEIPT', 'POOL', 'ORDER_LINE'] as const;
export type ErpAdjustmentTarget = (typeof ERP_ADJUSTMENT_TARGETS)[number];

/** The most lines one adjustment takes. */
export const ERP_ADJUSTMENT_LINES_MAX = 2_000;

/** What names stock costing in the ledger's source events. */
export const ERP_STOCK_COST_SOURCE = 'ERP_STOCK_COST';

export function stockCostEventId(batchId: string, attempt: number): string {
    return `stock-cost:${batchId}:${attempt}`;
}
