/**
 * ERP's stock, as another module may read it (Inflect Business P25.3c).
 *
 * Data only, read by the Platform's registry (`src/lib/modules/stock-read.ts`)
 * through a seam in `eslint-rules/module-boundaries.js`. The reads are ERP's
 * own usecase, loaded when one is asked for, so a reader of the registry does
 * not load the database client.
 */
import type { ModuleStockReader } from '../stock-read-types';

export const ERP_STOCK_READER: ModuleStockReader = {
    contract: 'inflect-erp-stock-read/1',
    listItems: async (db, scope, input) => (await import('@/app-layer/usecases/erp/stock-provider-read')).listStockItems(db, scope, input),
    readItem: async (db, scope, itemId) => (await import('@/app-layer/usecases/erp/stock-provider-read')).readStockItem(db, scope, itemId),
    readFigures: async (db, scope, itemIds) => (await import('@/app-layer/usecases/erp/stock-provider-read')).readStockFigures(db, scope, itemIds),
    listOrderMovements: async (db, scope, input) =>
        (await import('@/app-layer/usecases/erp/stock-provider-read')).listCustomerOrderMovements(db, scope, input),
};
