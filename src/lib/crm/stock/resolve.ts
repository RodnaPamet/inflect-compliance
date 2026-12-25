/**
 * The adapter for one stock connection (Inflect Business P10.2). This is the
 * one place a connection becomes an adapter, so a real stock provider (after
 * its sub-processor notice), or ERP's own inventory once P25 exposes a
 * read-only view, is added here and nowhere else.
 */
import type { CRM_STOCK_PROVIDER_NOT_BUILT, CrmStockProviderName, StockAdapter, StockResult } from './contract';
import { syntheticStockAdapter, type SyntheticStockSource } from './synthetic';

/** What a provider this build cannot read answers: that it could not, never "nothing there". */
const unavailable = async (): Promise<StockResult<never>> => ({ ok: false, failure: 'UNAVAILABLE' });
const UNREADABLE: StockAdapter = { listItems: unavailable, readItem: unavailable, readAvailability: unavailable, listMovements: unavailable };

/** `source` is where the synthetic provider keeps a connection's stock; a real provider would ignore it. */
export function stockAdapterFor(
    connection: { provider: CrmStockProviderName | typeof CRM_STOCK_PROVIDER_NOT_BUILT },
    source: SyntheticStockSource,
): StockAdapter {
    switch (connection.provider) {
        case 'SYNTHETIC':
            return syntheticStockAdapter(source);
        case 'ERP_INVENTORY':
            return UNREADABLE;
    }
}
