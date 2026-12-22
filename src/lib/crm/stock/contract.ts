/**
 * CRM's stock adapter contract (Inflect Business P10.2): what CRM asks the
 * authoritative stock system behind a stock connection, and what it is told.
 * Pure types and constants, no I/O.
 *
 * The adapter READS and nothing else: the items the provider keeps, each
 * item's balances (on hand and reserved, per warehouse and lot, with the time
 * each figure is from) and the deliveries and returns it recorded. It has no
 * method that reserves, moves, adjusts or values stock, and no cost field:
 * delivery tracking in CRM has no stock-posting effect, and the cost of stock
 * is not CRM's to see. A unit test holds the method set.
 *
 * Every answer is a RESULT, never a throw: `ok` with a value, or a closed
 * failure code. A failure is never read as "nothing there": a provider that
 * could not be reached has no stock CRM knows of, which is not zero.
 */

/** SYNTHETIC is CRM's own fixture; ERP_INVENTORY is the workspace's ERP stock (P25.3c), read only. */
export const CRM_STOCK_PROVIDERS = ['SYNTHETIC', 'ERP_INVENTORY'] as const;
export type CrmStockProviderName = (typeof CRM_STOCK_PROVIDERS)[number];

/** Why an operation has no value. Closed: a new code is a decision. */
export const STOCK_FAILURES = [
    /** The provider answered that it could not serve the request now. */
    'UNAVAILABLE',
    /** No answer in time. */
    'TIMEOUT',
    /** An answer CRM could not read in the documented shape. */
    'UNEXPECTED_SHAPE',
    /** The provider keeps no such item. */
    'NOT_FOUND',
    /** The provider can no longer resume from the cursor CRM held. */
    'CURSOR_EXPIRED',
    /**
     * This workspace may not read that provider now: it does not hold both CRM
     * and ERP, or CRM's reading of ERP is switched off (P25.3c).
     */
    'NOT_OFFERED',
] as const;
export type StockFailure = (typeof STOCK_FAILURES)[number];

export type StockResult<T> = { ok: true; value: T } | { ok: false; failure: StockFailure };

/** An item the provider keeps, with its unit. */
export interface StockItem {
    externalItemId: string;
    itemLabel: string | null;
    /** The provider's unit code for the item (`pcs`, `kg`). */
    unitCode: string;
}

export interface StockItemPage {
    items: StockItem[];
    /** Where the next page starts, or null at the end. */
    nextCursor: string | null;
}

/** One balance of an item: in one warehouse and lot, in one unit, at one time. */
export interface StockBalance {
    warehouseCode: string;
    lotCode: string | null;
    unitCode: string;
    /** Decimal text. */
    onHand: string;
    /** Decimal text: what the provider's own reservations hold. */
    reserved: string;
    /** When the provider's figure is from. */
    sourceTime: Date;
    /**
     * The provider keeps the figure and promises nothing about it now, however
     * recent it is: a warehouse frozen while who keeps its stock is settled.
     * The line it is part of is never FRESH.
     */
    notPromised?: boolean;
}

/**
 * What the provider holds of one item now. `answeredAt` is when the provider
 * answered: an item with no balance anywhere answers an empty list, which is
 * zero as of then, never unknown. `incomplete` says the balances are only a
 * part of what there is, because another system keeps the rest: the line is
 * never FRESH, and with no balance at all it is UNAVAILABLE, never zero.
 */
export interface StockItemAvailability {
    externalItemId: string;
    answeredAt: Date;
    balances: StockBalance[];
    incomplete?: boolean;
}

/**
 * One delivery or return as the provider recorded it, AS READ: CRM keys it by
 * `sourceId` and reads every other member strictly (`readStockMovement`), so
 * a movement the provider got wrong is recorded and refused, never guessed.
 */
export interface RawStockMovement {
    sourceId: unknown;
    kind: unknown;
    orderReference: unknown;
    deliveryReference: unknown;
    occurredAt: unknown;
    lines: unknown;
}

export interface StockMovementPage {
    movements: RawStockMovement[];
    /** Where the next read resumes. */
    nextCursor: string;
    /** Whether more movements wait after this page. */
    more: boolean;
}

/** The most items or movements one page may ask for, and items one availability read. */
export const STOCK_PAGE_MAX = 100;
export const STOCK_AVAILABILITY_ITEMS_MAX = 100;

/**
 * The adapter: reads only. Adding a method here is a decision recorded with
 * the method set in `tests/unit/crm/stock-adapter.test.ts`.
 */
export interface StockAdapter {
    /** Items, a page at a time, optionally those whose id or label holds `search`. */
    listItems(input: { search?: string | null; cursor?: string | null; take: number }): Promise<StockResult<StockItemPage>>;
    /** One item, or NOT_FOUND. */
    readItem(externalItemId: string): Promise<StockResult<StockItem>>;
    /** Balances of up to `STOCK_AVAILABILITY_ITEMS_MAX` items, each with its own answer. */
    readAvailability(externalItemIds: readonly string[]): Promise<StockResult<StockItemAvailability[]>>;
    /** Deliveries and returns after `cursor` (null: from the start), in the order recorded. */
    listMovements(cursor: string | null, take: number): Promise<StockResult<StockMovementPage>>;
}

/** The read methods an adapter has, and no other. */
export const STOCK_ADAPTER_METHODS = ['listItems', 'readItem', 'readAvailability', 'listMovements'] as const;
