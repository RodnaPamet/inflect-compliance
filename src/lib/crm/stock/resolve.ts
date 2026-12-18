/**
 * The adapter for one stock connection (Inflect Business P10.2). This is the
 * one place a connection becomes an adapter, so a real stock provider (after
 * its sub-processor notice), or ERP's own inventory once P25 exposes a
 * read-only view, is added here and nowhere else.
 */
import type { CrmStockProviderName, StockAdapter } from './contract';
import { syntheticStockAdapter, type SyntheticStockSource } from './synthetic';

/** `source` is where the synthetic provider keeps a connection's stock; a real provider would ignore it. */
export function stockAdapterFor(connection: { provider: CrmStockProviderName }, source: SyntheticStockSource): StockAdapter {
    switch (connection.provider) {
        case 'SYNTHETIC':
            return syntheticStockAdapter(source);
    }
}
