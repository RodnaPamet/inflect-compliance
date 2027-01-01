/**
 * How ERP's stock reads in НАП's lists for the file on demand (Inflect
 * Business P26.2). Pure and client-safe.
 */
import type { ErpValueEffect } from '@/lib/erp/costing/contract';
import type { StockMovementKind, StockSourceKind } from '@/lib/erp/stock';

/** Where the file puts goods between two warehouses: the format asks for them, and they are in neither. */
export const SAFT_ON_THE_WAY = 'НА ПЪТ';

/**
 * НАП's kind of stock, as the account chosen for it says: materials, products,
 * goods for sale or unfinished work. `null` where the account says none of
 * them, because only the company knows what it keeps there.
 */
export function saftStockKind(nraAccount: string | null): string | null {
    const group = nraAccount?.slice(0, 3);
    return group === '302' ? '10' : group === '303' ? '20' : group === '304' ? '30' : group === '611' ? '40' : null;
}

export interface SaftStockCause {
    readonly effect: ErpValueEffect;
    /** Of the movement; null for a change of value alone. */
    readonly movementKind: StockMovementKind | null;
    readonly sourceKind: StockSourceKind | null;
    readonly correctionReason: string | null;
    /** Whether goods, or value where no goods moved, were added. */
    readonly adds: boolean;
}

const OTHER = '180';

/** НАП's kind of movement. What its list has no word for is `180`, other movements: that is what the code is for. */
export function saftMovementType(c: SaftStockCause): string {
    switch (c.movementKind) {
        case 'RECEIPT': return c.sourceKind === 'PURCHASE_ORDER' ? '10' : OTHER;
        case 'DISPATCH': return c.sourceKind === 'SALES_ORDER' ? '30' : OTHER;
        case 'CUSTOMER_RETURN':
        case 'UNDELIVERED_RETURN': return '40';
        case 'SUPPLIER_RETURN': return '50';
        case 'TRANSFER_OUT':
        case 'TRANSFER_IN': return '80';
        case 'CORRECTION':
            if (c.correctionReason === 'COUNT_DIFFERENCE' || c.correctionReason === 'FOUND') return c.adds ? '110' : '120';
            if (!c.adds && c.correctionReason === 'DAMAGE') return '160';
            return !c.adds && c.correctionReason === 'EXPIRED' ? '170' : OTHER;
        case null: break;
        default: return OTHER;
    }
    switch (c.effect) {
        case 'LANDED_COST': return '90';
        case 'BILL_VARIANCE': return c.adds ? '100' : '101';
        case 'WRITE_UP': return '130';
        case 'WRITE_DOWN': return '140';
        default: return OTHER;
    }
}

/** What one unit is worth in cents, rounded half up; nothing where there is none. */
export function saftUnitPrice(valueMinor: bigint, quantityMicro: bigint): number {
    if (quantityMicro <= BigInt(0) || valueMinor <= BigInt(0)) return 0;
    const [twice, scale] = [BigInt(2), BigInt(1_000_000)];
    return Number((twice * valueMinor * scale + quantityMicro) / (twice * quantityMicro));
}
