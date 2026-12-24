/**
 * What one module may read of another's stock (Inflect Business P25.3c).
 *
 * The reader is the module that KEEPS the stock: it declares how its stock is
 * read (`src/lib/modules/<m>/stock-read.ts`), and the registry
 * (`src/lib/modules/stock-read.ts`) is the only way to it. Types only, so
 * neither side imports the other.
 *
 * Every method reads and nothing else: it is called inside a transaction the
 * database itself holds READ ONLY, whose context holds the keeping module and
 * no other. No method carries a cost, a price or a value.
 */
import type { PrismaTx } from '@/lib/db-context';

/** The workspace being read. The reader names nobody, because the answer is the workspace's. */
export interface ModuleStockScope {
    readonly tenantId: string;
}

export interface ModuleStockItem {
    readonly itemId: string;
    readonly sku: string;
    readonly itemLabel: string;
    /** The unit the module counts the item in. */
    readonly unitCode: string;
}

export interface ModuleStockItemPage {
    readonly items: readonly ModuleStockItem[];
    readonly nextCursor: string | null;
}

/** An item's stock in one warehouse the module keeps, in the item's own unit. */
export interface ModuleStockFigure {
    readonly warehouseCode: string;
    /** Decimal text. What may be sent: neither quarantined nor expired stock is in it. */
    readonly onHand: string;
    /** Decimal text: what the module's own reservations hold of that. */
    readonly reserved: string;
    /** When the figure is from: the read, or the freeze that confirmed it. */
    readonly asOf: Date;
    /** Whether the module stands behind the figure now; a frozen warehouse promises nothing. */
    readonly promised: boolean;
}

export interface ModuleStockAnswer {
    readonly itemId: string;
    /** The unit every figure is counted in. */
    readonly unitCode: string;
    /** When the figures were read. */
    readonly answeredAt: Date;
    readonly figures: readonly ModuleStockFigure[];
    /** Whether the figures are all there is: false while another system keeps any warehouse in use. */
    readonly whole: boolean;
}

export interface ModuleStockOrderMovementLine {
    readonly itemId: string;
    readonly unitCode: string;
    /** Decimal text, more than zero. */
    readonly quantity: string;
    readonly lotCode: string | null;
}

/** Goods that left for a customer, or came back, as the module's journal holds them. */
export interface ModuleStockOrderMovement {
    /** The movement's number in the journal: gapless, and in the order committed. */
    readonly movementNumber: number;
    /** OUT: left for the customer. IN: came back, or never left after all. */
    readonly direction: 'OUT' | 'IN';
    /** The movement this one undoes, by number, when it undoes one. */
    readonly undoes: number | null;
    readonly orderReference: string;
    readonly documentRef: string | null;
    readonly warehouseCode: string;
    readonly occurredAt: Date;
    readonly lines: readonly ModuleStockOrderMovementLine[];
}

export interface ModuleStockMovementPage {
    readonly movements: readonly ModuleStockOrderMovement[];
    /** The number the next read starts after. */
    readonly readTo: number;
    readonly more: boolean;
}

export interface ModuleStockReader {
    /** The versioned contract every answer follows. */
    readonly contract: string;
    /** Goods in use, by SKU, optionally those whose SKU or label holds `search`. */
    readonly listItems: (
        db: PrismaTx,
        scope: ModuleStockScope,
        input: { search: string | null; cursor: string | null; take: number },
    ) => Promise<ModuleStockItemPage>;
    /** One item, or null. */
    readonly readItem: (db: PrismaTx, scope: ModuleStockScope, itemId: string) => Promise<ModuleStockItem | null>;
    /** The stock of the items it keeps among `itemIds`; one it does not know is left out. */
    readonly readFigures: (db: PrismaTx, scope: ModuleStockScope, itemIds: readonly string[]) => Promise<readonly ModuleStockAnswer[]>;
    /**
     * Goods sent to and returned by a customer after movement `after`, for
     * orders whose reference matches `orderPattern` (a POSIX pattern, case
     * ignored). Null when `after` is past the journal's end, so the number was
     * never this journal's.
     */
    readonly listOrderMovements: (
        db: PrismaTx,
        scope: ModuleStockScope,
        input: { after: number; take: number; orderPattern: string },
    ) => Promise<ModuleStockMovementPage | null>;
}
