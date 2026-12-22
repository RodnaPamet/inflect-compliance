/**
 * Pure helpers for CRM's stock connections page (Inflect Business P10.2b):
 * the wire shapes the connection routes answer, and the change bodies as the
 * routes take them. No React, so each is unit-tested alone.
 */
import type { CrmStockConnectionDetail, CrmStockConnectionView } from '@/app-layer/usecases/crm/stock-connections';
import type { CrmStockLinkResult, CrmStockLinkView, CrmStockProviderItem } from '@/app-layer/usecases/crm/stock-links';
import type { Wire } from '@/lib/crm/stock/screens';

export type StockConnectionWire = Wire<CrmStockConnectionView>;
export type StockConnectionDetailWire = Wire<CrmStockConnectionDetail>;
export type StockItemWire = Wire<CrmStockProviderItem>;
export type StockLinkWire = Wire<CrmStockLinkView>;
export type StockLinkResultWire = Wire<CrmStockLinkResult>;

export interface StockItemPageWire {
    items: StockItemWire[];
    nextCursor: string | null;
}

export interface StockLinkPageWire {
    links: StockLinkWire[];
    nextCursor: string | null;
}

/** The server's providers, spelled out; a unit test holds them to the server's. */
export const STOCK_PROVIDER_VALUES = ['SYNTHETIC', 'ERP_INVENTORY'] as const;
export type StockProviderValue = (typeof STOCK_PROVIDER_VALUES)[number];

/** The server's label limit (`CRM_STOCK_LABEL_MAX`); a unit test holds them equal. */
export const STOCK_LABEL_MAX = 80;

/** Whether the connection is in use or was stopped. */
export function stockConnectionInUse(connection: Pick<StockConnectionWire, 'disabledAt'>): boolean {
    return connection.disabledAt === null;
}

/** What the list route answers: every connection, and the stock systems the workspace may connect now. */
export interface StockConnectionListWire {
    connections: StockConnectionWire[];
    offeredProviders: StockProviderValue[];
}

/** The create body as the route takes it, or what is missing. */
export function createStockConnectionBody(draft: {
    provider: StockProviderValue | null;
    connectionLabel: string;
}): { ok: true; body: { provider: StockProviderValue; connectionLabel: string } } | { ok: false; missing: 'provider' | 'label' } {
    if (!draft.provider) return { ok: false, missing: 'provider' };
    const connectionLabel = draft.connectionLabel.trim();
    if (!connectionLabel) return { ok: false, missing: 'label' };
    return { ok: true, body: { provider: draft.provider, connectionLabel: connectionLabel.slice(0, STOCK_LABEL_MAX) } };
}

/** A change, naming the version on screen. */
export function stockConnectionChangeBody(
    connection: Pick<StockConnectionWire, 'version'>,
    change: { connectionLabel?: string; disabled?: boolean },
): { expectedVersion: number; connectionLabel?: string; disabled?: boolean } {
    return { expectedVersion: connection.version, ...change };
}
