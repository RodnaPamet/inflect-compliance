/**
 * The adapter for one stock connection (Inflect Business P10.2). This is the
 * one place a connection becomes an adapter, so a real stock provider (after
 * its sub-processor notice) is added here and nowhere else.
 *
 * ERP's inventory (P25.3c) is reached through the Platform's registry of
 * module stock readers and never by importing ERP code, bound to the caller's
 * own workspace. While its brake is on the adapter is given no reader, so it
 * answers `NOT_OFFERED` to everything.
 */
import type { RequestContext } from '@/app-layer/types';
import { mayReadModuleStock, moduleStockReaderFor } from '@/lib/modules/stock-read';
import { CRM_STOCK_PROVIDERS, type CrmStockProviderName, type StockAdapter } from './contract';
import { erpInventoryStockAdapter } from './inventory-provider';
import { CRM_ERP_STOCK_PROVIDER_ACTIVE } from './inventory-provider-brake';
import { syntheticStockAdapter, type SyntheticStockSource } from './synthetic';

/** `source` is where the synthetic provider keeps a connection's stock; every other provider ignores it. */
export function stockAdapterFor(
    ctx: RequestContext,
    connection: { provider: CrmStockProviderName },
    source: SyntheticStockSource,
): StockAdapter {
    switch (connection.provider) {
        case 'SYNTHETIC':
            return syntheticStockAdapter(source);
        case 'ERP_INVENTORY':
            return erpInventoryStockAdapter(CRM_ERP_STOCK_PROVIDER_ACTIVE ? moduleStockReaderFor(ctx, 'CRM', 'ERP') : null);
    }
}

/** The providers this workspace may connect now. ERP's needs the brake off and both modules held. */
export async function offeredStockProviders(ctx: RequestContext): Promise<CrmStockProviderName[]> {
    const erp = CRM_ERP_STOCK_PROVIDER_ACTIVE && (await mayReadModuleStock(ctx.tenantId, 'CRM', 'ERP'));
    return CRM_STOCK_PROVIDERS.filter((p) => p !== 'ERP_INVENTORY' || erp);
}
