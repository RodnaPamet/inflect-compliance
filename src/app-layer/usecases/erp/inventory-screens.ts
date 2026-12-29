/**
 * What the stock screens may offer (Inflect Business P25.2c), decided here on
 * the server the way the stock usecases decide it, so a page never shows a
 * button the API would refuse. What a row's own status still allows is read
 * from the row (`can` on a transfer, an exception, a correction, an opening).
 * Pure: reads only the context.
 *
 * @module usecases/erp/inventory-screens
 */
import type { RequestContext } from '@/app-layer/types';
import { ERP_STOCK_WRITES_ACTIVE } from '@/lib/erp/stock-brake';
import { holdsErpInventoryKey, holdsErpKey, isErpPerson } from './policy';

export interface ErpStockAccess {
    /** Reads stock at all. */
    view: boolean;
    /** Moves stock: receives, picks, sends out, transfers. */
    warehouse: boolean;
    /** Keeps warehouses, bins and item rules, and prepares openings and corrections, in person. */
    manage: boolean;
    /** Approves what somebody else prepared, in person. */
    approve: boolean;
    /** Reads the workspace's units, which adding an item's unit takes. */
    units: boolean;
    /** New stock movements are not paused (`ERP_STOCK_WRITES_ACTIVE`). */
    writesActive: boolean;
    /** The reader, so a freeze is never offered for lifting to whoever made it. */
    userId: string | null;
}

/** What the reader may do with the workspace's stock. */
export function erpStockAccess(ctx: RequestContext): ErpStockAccess {
    const person = isErpPerson(ctx);
    return {
        view: holdsErpInventoryKey(ctx, 'view'),
        warehouse: holdsErpInventoryKey(ctx, 'warehouse'),
        manage: person && holdsErpInventoryKey(ctx, 'manage'),
        approve: person && holdsErpInventoryKey(ctx, 'approve'),
        units: holdsErpKey(ctx, 'view'),
        writesActive: ERP_STOCK_WRITES_ACTIVE,
        userId: ctx.userId ?? null,
    };
}
