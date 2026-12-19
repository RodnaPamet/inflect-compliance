/**
 * The stock screens' pure parts (Inflect Business P10.2b): the API paths the
 * order sheet and the stock connections page read, each read back by the
 * route's own query schema; the create, change, link and unlink bodies, each
 * accepted by the route's strict body schema; the rule that keeps one command
 * id for one change, so a lost answer sent again replays the first result;
 * and how a line's availability reads, where only a fresh figure says
 * whether there is enough and no answer never reads as zero.
 */
import {
    CrmStockConnectionCreateBody,
    CrmStockConnectionUpdateBody,
    CrmStockItemListQuery,
    CrmStockLinkListQuery,
    CrmStockLinkSetBody,
} from '@/app-layer/schemas/crm/stock.schemas';
import {
    STOCK_CONNECTIONS_PATH,
    STOCK_REFRESH_PATH,
    newStockCommandId,
    orderAvailabilityPath,
    stockCommandFor,
    stockConnectionPath,
    stockItemsPath,
    stockLinkBody,
    stockProductLinkPath,
} from '@/lib/crm/stock/screens';
import {
    createStockConnectionBody,
    stockConnectionChangeBody,
    stockConnectionInUse,
} from '@/app/t/[tenantSlug]/(app)/admin/crm/stock/stock-settings-ui';
import { availabilityDetail, availabilityStateKey, movementKindKey, refreshOutcomeKey } from '@/app/t/[tenantSlug]/(app)/crm/orders/order-ui';

function queryOf(path: string): Record<string, string> {
    const url = new URL(path, 'https://x.test');
    return Object.fromEntries(url.searchParams.entries());
}

describe('stock paths', () => {
    it('names each route, escaping an id', () => {
        expect(orderAvailabilityPath('o 1')).toBe('/crm/orders/o%201/availability');
        expect(STOCK_REFRESH_PATH).toBe('/crm/stock-refresh');
        expect(STOCK_CONNECTIONS_PATH).toBe('/admin/crm/stock-connections');
        expect(stockConnectionPath('c 1')).toBe('/admin/crm/stock-connections/c%201');
        expect(stockConnectionPath('c1', 'links')).toBe('/admin/crm/stock-connections/c1/links');
        expect(stockConnectionPath('c1', 'items')).toBe('/admin/crm/stock-connections/c1/items');
    });

    it('reads a page of items with a trimmed search and a cursor the route accepts', () => {
        expect(stockItemsPath('c1')).toBe('/admin/crm/stock-connections/c1/items');
        const path = stockItemsPath('c1', { search: '  desk  ', cursor: 'p2' });
        expect(CrmStockItemListQuery.parse(queryOf(path))).toEqual({ search: 'desk', cursor: 'p2' });
        const long = stockItemsPath('c1', { search: 'x'.repeat(200) });
        expect(CrmStockItemListQuery.safeParse(queryOf(long)).success).toBe(true);
        expect(stockItemsPath('c1', { search: '   ' })).toBe('/admin/crm/stock-connections/c1/items');
    });

    it('reads one product’s link with a query the route accepts', () => {
        const path = stockProductLinkPath('c1', 'p1');
        expect(path.startsWith('/admin/crm/stock-connections/c1/links?')).toBe(true);
        expect(CrmStockLinkListQuery.parse(queryOf(path))).toEqual({ productId: 'p1', limit: 1 });
    });
});

describe('stock connection bodies', () => {
    it('asks for a provider, then a name, and sends what the route takes', () => {
        expect(createStockConnectionBody({ provider: null, connectionLabel: 'Main' })).toEqual({ ok: false, missing: 'provider' });
        expect(createStockConnectionBody({ provider: 'SYNTHETIC', connectionLabel: '  ' })).toEqual({ ok: false, missing: 'label' });
        const built = createStockConnectionBody({ provider: 'SYNTHETIC', connectionLabel: '  Main warehouse  ' });
        expect(built).toEqual({ ok: true, body: { provider: 'SYNTHETIC', connectionLabel: 'Main warehouse' } });
        if (built.ok) expect(CrmStockConnectionCreateBody.safeParse(built.body).success).toBe(true);
    });

    it('names the version on screen with each change', () => {
        const body = stockConnectionChangeBody({ version: 4 }, { disabled: true });
        expect(body).toEqual({ expectedVersion: 4, disabled: true });
        expect(CrmStockConnectionUpdateBody.safeParse(body).success).toBe(true);
        expect(CrmStockConnectionUpdateBody.safeParse(stockConnectionChangeBody({ version: 4 }, { connectionLabel: 'B' })).success).toBe(true);
    });

    it('reads a connection as in use until it is stopped', () => {
        expect(stockConnectionInUse({ disabledAt: null })).toBe(true);
        expect(stockConnectionInUse({ disabledAt: '2026-12-18T10:00:00.000Z' })).toBe(false);
    });
});

describe('stock link commands', () => {
    const mint = (() => {
        let n = 0;
        return () => `stock-cmd-${++n}`;
    })();

    it('keeps one command id for the same change and mints another when it differs', () => {
        const draft = { productId: 'p1', externalItemId: 'ITEM-1', expectedLinkId: null };
        const first = stockCommandFor(null, draft, mint);
        expect(stockCommandFor(first, { ...draft }, mint)).toBe(first);
        const other = stockCommandFor(first, { ...draft, externalItemId: 'ITEM-2' }, mint);
        expect(other.id).not.toBe(first.id);
        const replaced = stockCommandFor(first, { ...draft, expectedLinkId: 'l1' }, mint);
        expect(replaced.id).not.toBe(first.id);
    });

    it('builds the link and unlink bodies the route accepts, and asks for a product first', () => {
        expect(stockLinkBody({ productId: null, externalItemId: 'ITEM-1', expectedLinkId: null }, 'stock-aaaaaaaa')).toEqual({ ok: false, missing: 'product' });
        const link = stockLinkBody({ productId: 'p1', externalItemId: 'ITEM-1', expectedLinkId: null }, 'stock-aaaaaaaa');
        const unlink = stockLinkBody({ productId: 'p1', externalItemId: null, expectedLinkId: 'l1' }, 'stock-bbbbbbbb');
        for (const built of [link, unlink]) {
            expect(built.ok).toBe(true);
            if (built.ok) expect(CrmStockLinkSetBody.safeParse(built.body).success).toBe(true);
        }
    });

    it('mints a command id the route accepts', () => {
        const id = newStockCommandId();
        expect(id).toMatch(/^stock-[0-9a-f-]{32,36}$/);
        expect(CrmStockLinkSetBody.safeParse({ productId: 'p1', externalItemId: null, expectedLinkId: 'l1', commandId: id }).success).toBe(true);
    });
});

describe('a line’s availability on the order sheet', () => {
    const base = { available: '12', quantity: '10', unitLabel: 'pcs', unitCode: 'pcs', productId: 'p1' };

    it('says enough or not enough only for a fresh figure', () => {
        expect(availabilityStateKey({ state: 'FRESH', sufficient: true })).toBe('crm.orders.fulfilment.check.state.ENOUGH');
        expect(availabilityStateKey({ state: 'FRESH', sufficient: false })).toBe('crm.orders.fulfilment.check.state.SHORT');
        expect(availabilityStateKey({ state: 'STALE', sufficient: null })).toBe('crm.orders.fulfilment.check.state.STALE');
        expect(availabilityStateKey({ state: 'UNAVAILABLE', sufficient: null })).toBe('crm.orders.fulfilment.check.state.UNAVAILABLE');
    });

    it('shows a figure only where the stock system gave one, never a zero for no answer', () => {
        expect(availabilityDetail({ ...base, state: 'FRESH', sufficient: true })).toEqual({
            key: 'crm.orders.fulfilment.check.detail.FRESH',
            values: { available: '12', quantity: '10', unit: 'pcs' },
        });
        expect(availabilityDetail({ ...base, state: 'STALE', sufficient: null })?.key).toBe('crm.orders.fulfilment.check.detail.STALE');
        const unanswered = availabilityDetail({ ...base, available: null, state: 'UNAVAILABLE', sufficient: null });
        expect(unanswered).toEqual({ key: 'crm.orders.fulfilment.check.detail.UNAVAILABLE', values: {} });
        expect(availabilityDetail({ ...base, available: null, state: 'NOT_LINKED', sufficient: null })?.key).toBe('crm.orders.fulfilment.check.detail.NOT_LINKED');
        expect(availabilityDetail({ ...base, available: null, productId: null, state: 'NOT_LINKED', sufficient: null })?.key).toBe(
            'crm.orders.fulfilment.check.detail.NO_PRODUCT',
        );
        expect(availabilityDetail({ ...base, available: null, unitCode: 'kg', state: 'UNIT_MISMATCH', sufficient: null })).toEqual({
            key: 'crm.orders.fulfilment.check.detail.UNIT_MISMATCH',
            values: { unitCode: 'kg', unit: 'pcs' },
        });
    });

    it('names a movement’s kind and a read’s outcome, an unknown one as no answer', () => {
        expect(movementKindKey('DELIVERY')).toBe('crm.orders.fulfilment.movements.kind.DELIVERY');
        expect(movementKindKey(null)).toBe('crm.orders.fulfilment.movements.kind.UNREADABLE');
        expect(refreshOutcomeKey('CAUGHT_UP')).toBe('crm.orders.fulfilment.refresh.outcome.CAUGHT_UP');
        expect(refreshOutcomeKey('SOMETHING_NEW')).toBe('crm.orders.fulfilment.refresh.outcome.PROVIDER_FAILED');
    });
});
