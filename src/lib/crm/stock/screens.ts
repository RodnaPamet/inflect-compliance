/**
 * What CRM's stock screens share (Inflect Business P10.2b): the order sheet's
 * fulfilment panel and the stock connections page of CRM's admin section.
 * Each status's badge tone, the API paths, and the one command id a change
 * keeps across a retry. Pure and free of server code, so a client island, the
 * server page and a unit test import the same thing.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { CrmStockLineState } from './availability';

export { toWire, type Wire } from '@/lib/crm/accounting/screens';

/** How a line's availability reads at a glance. Only a fresh read can be good news. */
export const STOCK_LINE_STATE_VARIANT: Record<CrmStockLineState, StatusBadgeVariant> = {
    FRESH: 'success',
    STALE: 'warning',
    UNAVAILABLE: 'error',
    NOT_LINKED: 'neutral',
    UNIT_MISMATCH: 'warning',
};

/** A movement counted on the order, or refused with its reason. */
export const STOCK_MOVEMENT_STATE_VARIANT: Record<'APPLIED' | 'REJECTED', StatusBadgeVariant> = {
    APPLIED: 'success',
    REJECTED: 'error',
};

/** An order's availability, read live from the stock system. */
export function orderAvailabilityPath(orderId: string): string {
    return `/crm/orders/${encodeURIComponent(orderId)}/availability`;
}

/** Read the stock system's deliveries and returns now (the workspace's, not one order's). */
export const STOCK_REFRESH_PATH = '/crm/stock-refresh';

export const STOCK_CONNECTIONS_PATH = '/admin/crm/stock-connections';

/** One connection, its links, or its provider's items. */
export function stockConnectionPath(connectionId: string, part?: 'links' | 'items'): string {
    return `${STOCK_CONNECTIONS_PATH}/${encodeURIComponent(connectionId)}${part ? `/${part}` : ''}`;
}

/** A page of the provider's items, optionally searched. */
export function stockItemsPath(connectionId: string, opts: { search?: string; cursor?: string | null } = {}): string {
    const params = new URLSearchParams();
    const search = opts.search?.trim();
    if (search) params.set('search', search.slice(0, 80));
    if (opts.cursor) params.set('cursor', opts.cursor);
    const query = params.toString();
    return `${stockConnectionPath(connectionId, 'items')}${query ? `?${query}` : ''}`;
}

/** One product's effective link on a connection (none, or one). */
export function stockProductLinkPath(connectionId: string, productId: string): string {
    const params = new URLSearchParams({ productId, limit: '1' });
    return `${stockConnectionPath(connectionId, 'links')}?${params.toString()}`;
}

/**
 * One command id per change the person asks for: kept when the same change
 * is sent again after a lost answer, so the server answers with the first
 * result; a new one as soon as the change differs.
 */
export function newStockCommandId(): string {
    const c = globalThis.crypto;
    if (c && typeof c.randomUUID === 'function') return `stock-${c.randomUUID()}`;
    const bytes = new Uint8Array(16);
    c.getRandomValues(bytes);
    return `stock-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export interface StockLinkDraft {
    productId: string | null;
    /** The provider's item, or null to unlink. */
    externalItemId: string | null;
    /** The product's effective link on screen, which the change replaces; null when it has none. */
    expectedLinkId: string | null;
}

/** The same command id while the change is the same; a new one otherwise. */
export function stockCommandFor(
    previous: { key: string; id: string } | null,
    draft: StockLinkDraft,
    mint: () => string = newStockCommandId,
): { key: string; id: string } {
    const key = JSON.stringify([draft.productId, draft.externalItemId, draft.expectedLinkId]);
    return previous && previous.key === key ? previous : { key, id: mint() };
}

/** The link body as the route takes it, or what is missing. */
export function stockLinkBody(
    draft: StockLinkDraft,
    commandId: string,
):
    | { ok: true; body: { productId: string; externalItemId: string | null; expectedLinkId: string | null; commandId: string } }
    | { ok: false; missing: 'product' } {
    if (!draft.productId) return { ok: false, missing: 'product' };
    return { ok: true, body: { productId: draft.productId, externalItemId: draft.externalItemId, expectedLinkId: draft.expectedLinkId, commandId } };
}
