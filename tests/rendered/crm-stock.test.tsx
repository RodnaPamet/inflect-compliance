/**
 * CRM's stock system screens (Inflect Business P10.2b), rendered.
 *
 *   The order     shows per line what was ordered, delivered, returned and
 *                 the net, and every movement read for it, counted or refused
 *                 with its reason. Checking stock and reading deliveries are
 *                 offered only as the order's `can` says; a line the stock
 *                 system gave no figure for never reads as zero.
 *   The page      lists every stock connection, in use or stopped, and opens
 *                 one beside the list with the stock system's items.
 *   Linking       names the product's current link, sends a lost answer again
 *                 under the SAME command id, and shows a link changed
 *                 meanwhile, whose next attempt names it under a new id.
 *   Unlinking     asks first, then sends the link on screen with no item.
 *   Stopping      names the version on screen and reads the connection again
 *                 when it moved.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const resolve = (ns: string, key: string): unknown =>
        `${ns}.${key}`.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), en);
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, params?: Record<string, unknown>) => {
            let v = resolve(ns, key);
            if (typeof v !== 'string') return key;
            if (params) for (const [p, val] of Object.entries(params)) v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
            return v as string;
        };
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/admin/crm/stock',
    useSearchParams: () => new URLSearchParams(''),
}));

jest.mock('@/lib/tenant-context-provider', () => {
    const context = { tenantSlug: 'acme', userId: 'u-ana' };
    const href = (path: string) => `/t/acme${path}`;
    const apiUrl = (path: string) => `/api/t/acme${path}`;
    return {
        ...jest.requireActual('@/lib/tenant-context-provider'),
        useTenantContext: () => context,
        useTenantHref: () => href,
        useTenantApiUrl: () => apiUrl,
    };
});

/**
 * What a read of a path returns (a stored value, else the fallback), every
 * path read, and each read again. `mutate(data)` stores what it is given.
 */
const mockSwrStore = new Map<string, unknown>();
const mockSwrPaths: string[] = [];
const mockRereads: string[] = [];
jest.mock('@/lib/hooks/use-tenant-swr', () => {
    const { useReducer } = jest.requireActual('react') as typeof import('react');
    return {
        useTenantSWR: (path: string | null, opts?: { fallbackData?: unknown }) => {
            const [, reread] = useReducer((n: number) => n + 1, 0);
            if (path) mockSwrPaths.push(path);
            return {
                data: path && mockSwrStore.has(path) ? mockSwrStore.get(path) : opts?.fallbackData,
                error: undefined,
                isLoading: false,
                isValidating: false,
                mutate: (data?: unknown) => {
                    if (path) {
                        mockRereads.push(path);
                        if (data !== undefined) mockSwrStore.set(path, data);
                    }
                    reread();
                    return Promise.resolve();
                },
            };
        },
    };
});

// The product picker is the shared async combobox, tested there: here a click chooses the chair.
jest.mock('@/components/ui/async-combobox', () => ({
    AsyncCombobox: ({ id, value, onChange }: { id: string; value: string | null; onChange: (o: { value: string; label: string } | null) => void }) => (
        <button type="button" data-testid={id} onClick={() => onChange({ value: 'p-chair', label: 'Chair' })}>
            {value ?? '—'}
        </button>
    ),
}));

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { FulfilmentPanel } from '@/app/t/[tenantSlug]/(app)/crm/orders/FulfilmentPanel';
import type { OrderDetailWire } from '@/app/t/[tenantSlug]/(app)/crm/orders/order-ui';
import { StockConnectionsClient } from '@/app/t/[tenantSlug]/(app)/admin/crm/stock/StockConnectionsClient';
import type {
    StockConnectionDetailWire,
    StockConnectionWire,
    StockItemPageWire,
    StockLinkWire,
    StockProviderValue,
} from '@/app/t/[tenantSlug]/(app)/admin/crm/stock/stock-settings-ui';
import { STOCK_CONNECTIONS_PATH, orderAvailabilityPath, stockConnectionPath, stockItemsPath, stockProductLinkPath } from '@/lib/crm/stock/screens';

const AT = '2026-12-18T09:00:00.000Z';

function jsonResponse(status: number, body: unknown) {
    return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

function movement(id: string, over: Partial<OrderDetailWire['fulfilment']['movements'][number]> = {}): OrderDetailWire['fulfilment']['movements'][number] {
    return {
        id,
        connectionId: 'c-1',
        sourceId: `src-${id}`,
        kind: 'DELIVERY',
        state: 'APPLIED',
        reasonCode: null,
        deliveryReference: null,
        occurredAt: AT,
        readAt: AT,
        lines: [{ position: 1, externalItemId: 'ITEM-1', unitCode: 'pcs', quantity: '1', warehouseCode: 'WH-1', lotCode: null, orderLinePosition: 1 }],
        ...over,
    };
}

/** The release gate's order: ten delivered as four then six, one returned, nine net, one over-delivery refused. */
function detail(can: Partial<OrderDetailWire['can']> = {}): OrderDetailWire {
    const qty = (quantity: string) => [{ position: 1, externalItemId: 'ITEM-1', unitCode: 'pcs', quantity, warehouseCode: 'WH-1', lotCode: null, orderLinePosition: 1 }];
    return {
        order: { id: 'o-1', status: 'CONFIRMED', version: 2 },
        lines: [{ position: 1, productId: 'p-desk', lineLabel: 'Desk', unitLabel: 'pcs', quantity: '10', netMinor: 100000, taxMinor: 20000, grossMinor: 120000 }],
        events: [],
        orderPolicy: 'DIRECT',
        intent: null,
        deliveryNotes: [],
        fulfilment: {
            lines: [{ position: 1, unitLabel: 'pcs', ordered: '10', delivered: '10', returned: '1', net: '9' }],
            totals: [{ unitLabel: 'pcs', ordered: '10', delivered: '10', returned: '1', net: '9' }],
            movements: [
                movement('m-1', { deliveryReference: 'DN-1', lines: qty('4') }),
                movement('m-2', { deliveryReference: 'DN-2', lines: qty('6') }),
                movement('m-3', { kind: 'RETURN', deliveryReference: 'DN-1', lines: qty('1') }),
                movement('m-4', { state: 'REJECTED', reasonCode: 'OVER_DELIVERY', deliveryReference: 'DN-3', lines: qty('1') }),
            ],
            truncated: false,
        },
        can: { confirm: false, cancel: false, offer: false, checkStock: false, refreshStock: false, ...can },
    } as unknown as OrderDetailWire;
}

const REFRESH_URL = '/api/t/acme/crm/stock-refresh';

let fetchMock: jest.Mock;
/** The answers each route gives, in order, keyed by method and path. */
let answers: Map<string, Array<() => Promise<Response>>>;
const originalFetch = global.fetch;
const sent = (method: string, url: string) =>
    (fetchMock.mock.calls as Array<[string, RequestInit | undefined]>)
        .filter(([u, init]) => u === url && (init?.method ?? 'GET') === method)
        .map(([, init]) => (init?.body ? JSON.parse(String(init.body)) : undefined));

function answer(method: string, url: string, respond: () => Promise<Response>) {
    const key = `${method} ${url}`;
    answers.set(key, [...(answers.get(key) ?? []), respond]);
}

beforeEach(() => {
    mockSwrStore.clear();
    mockSwrPaths.length = 0;
    mockRereads.length = 0;
    answers = new Map();
    fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
        const key = `${init?.method ?? 'GET'} ${url}`;
        const next = answers.get(key)?.shift();
        if (!next) throw new Error(`unexpected request ${key}`);
        return next();
    });
    global.fetch = fetchMock as unknown as typeof fetch;
});

afterAll(() => {
    global.fetch = originalFetch;
});

/** The dialog opened last (a dialog over the sheet). */
function topDialog(): HTMLElement {
    const open = screen.getAllByRole('dialog');
    return open[open.length - 1];
}

async function flush() {
    await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
    });
}

describe('an order’s deliveries and returns', () => {
    it('shows ordered, delivered, returned and net per line, and every movement counted or refused with its reason', () => {
        render(<FulfilmentPanel detail={detail()} onRead={jest.fn()} />);
        const line = document.getElementById('crm-order-fulfilment-line-1')!;
        expect(line.textContent).toContain('Desk');
        expect(line.textContent).toContain('Ordered 10 pcs · delivered 10 · returned 1 · net 9');

        expect(document.getElementById('crm-order-movement-m-1')!.textContent).toContain('Delivery · DN-1');
        expect(document.getElementById('crm-order-movement-m-1')!.textContent).toContain('Counted');
        expect(document.getElementById('crm-order-movement-m-2')!.textContent).toContain('6 pcs of item ITEM-1 from WH-1');
        expect(document.getElementById('crm-order-movement-m-3')!.textContent).toContain('Return · DN-1');
        const refused = document.getElementById('crm-order-movement-m-4')!;
        expect(refused.textContent).toContain('Refused');
        expect(refused.textContent).toContain('It would deliver more than was ordered.');
        // A counted movement carries no refusal sentence.
        expect(document.getElementById('crm-order-movement-m-1')!.textContent).not.toContain('It would');

        // Neither read is offered, and nothing was asked.
        expect(document.getElementById('crm-order-check-stock')).toBeNull();
        expect(document.getElementById('crm-order-refresh-stock')).toBeNull();
        expect(mockSwrPaths).not.toContain(orderAvailabilityPath('o-1'));
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('says no movement has been read yet, never an empty list', () => {
        const none = detail();
        render(<FulfilmentPanel detail={{ ...none, fulfilment: { ...none.fulfilment, movements: [] } }} onRead={jest.fn()} />);
        expect(document.getElementById('crm-order-movements-none')!.textContent).toBe('No delivery or return has been read for this order yet.');
        expect(document.getElementById('crm-order-movements')).toBeNull();
    });

    it('checks stock only when asked, and never shows a missing figure as zero', () => {
        const base = { externalItemId: 'ITEM-1', unitCode: 'pcs', onHand: null, reserved: null, available: null, sufficient: null, sourceTime: AT, failure: null, warehouses: [], unitLabel: 'pcs', quantity: '10', productId: 'p-desk' };
        mockSwrStore.set(orderAvailabilityPath('o-1'), {
            orderId: 'o-1',
            connection: { id: 'c-1', connectionLabel: 'Main stock', provider: 'SYNTHETIC' },
            readAt: AT,
            lines: [
                { ...base, position: 1, lineLabel: 'Desk', state: 'FRESH', onHand: '14', reserved: '2', available: '12', sufficient: true },
                { ...base, position: 2, lineLabel: 'Chair', state: 'STALE', onHand: '3', reserved: '0', available: '3' },
                { ...base, position: 3, lineLabel: 'Lamp', state: 'UNAVAILABLE', failure: { code: 'PROVIDER_FAILED' } },
                { ...base, position: 4, lineLabel: 'Rug', state: 'NOT_LINKED', externalItemId: null, unitCode: null, productId: null },
            ],
        });
        render(<FulfilmentPanel detail={detail({ checkStock: true })} onRead={jest.fn()} />);
        // Nothing is read until the person asks.
        expect(mockSwrPaths).not.toContain(orderAvailabilityPath('o-1'));
        fireEvent.click(screen.getByRole('button', { name: 'Check stock' }));
        expect(mockSwrPaths).toContain(orderAvailabilityPath('o-1'));

        expect(document.getElementById('crm-order-availability')!.textContent).toContain('Asked Main stock at');
        const fresh = document.getElementById('crm-order-availability-1')!.textContent;
        expect(fresh).toContain('Enough');
        expect(fresh).toContain('12 pcs available for 10 pcs ordered');
        const stale = document.getElementById('crm-order-availability-2')!.textContent;
        expect(stale).toContain('Out of date');
        expect(stale).toContain('too old to promise stock');
        const unanswered = document.getElementById('crm-order-availability-3')!.textContent!;
        expect(unanswered).toContain('No answer');
        expect(unanswered).toContain('That is not the same as none in stock.');
        expect(unanswered).not.toMatch(/\b0\b/);
        expect(document.getElementById('crm-order-availability-4')!.textContent).toContain('This line names no product');
    });

    it('reads deliveries now, says what was read, and reads the order again', async () => {
        const onRead = jest.fn();
        render(<FulfilmentPanel detail={detail({ refreshStock: true })} onRead={onRead} />);
        const result = { connectionId: 'c-1', failure: null, read: 3, sourceChanged: 0, restarted: false, readAt: AT };
        answer('POST', REFRESH_URL, async () => jsonResponse(200, { ...result, outcome: 'CAUGHT_UP', applied: 2, rejected: 1, replayed: 0 }));
        fireEvent.click(screen.getByRole('button', { name: 'Read deliveries now' }));
        await flush();
        expect(sent('POST', REFRESH_URL)).toEqual([{}]);
        expect(document.getElementById('crm-order-fulfilment-notice')!.textContent).toBe(
            'Every new delivery and return was read. Counted: 2. Refused: 1. Already read: 0.',
        );
        expect(onRead).toHaveBeenCalledTimes(1);

        answer('POST', REFRESH_URL, async () => jsonResponse(200, { ...result, outcome: 'PROVIDER_FAILED', applied: 0, rejected: 0, replayed: 0 }));
        fireEvent.click(screen.getByRole('button', { name: 'Read deliveries now' }));
        await flush();
        expect(document.getElementById('crm-order-fulfilment-notice')!.textContent).toContain('The stock system did not answer.');
        expect(onRead).toHaveBeenCalledTimes(2);

        // An answer that never arrived reads nothing again.
        answer('POST', REFRESH_URL, () => Promise.reject(new TypeError('network')));
        fireEvent.click(screen.getByRole('button', { name: 'Read deliveries now' }));
        await flush();
        expect(document.getElementById('crm-order-fulfilment-notice')!.textContent).toBe('The deliveries could not be read.');
        expect(onRead).toHaveBeenCalledTimes(2);
    });
});

function connection(id: string, over: Partial<StockConnectionWire> = {}): StockConnectionWire {
    return {
        id,
        provider: 'SYNTHETIC',
        connectionLabel: 'Main stock',
        movementsReadAt: AT,
        movementsReadOutcome: 'CAUGHT_UP',
        disabledAt: null,
        disabledByUserId: null,
        version: 3,
        createdByUserId: 'u-ana',
        createdAt: AT,
        updatedAt: AT,
        linkCount: 1,
        movementCounts: { applied: 3, rejected: 1 },
        ...over,
    };
}

const IN_USE = connection('c-1');
const STOPPED = connection('c-2', { connectionLabel: 'Old stock', movementsReadAt: null, movementsReadOutcome: null, disabledAt: AT, disabledByUserId: 'u-ana', version: 5 });

function stockLink(id: string, productId: string, productName: string, externalItemId: string): StockLinkWire {
    return {
        id,
        connectionId: 'c-1',
        productId,
        productName,
        externalItemId,
        providerUnitCode: 'pcs',
        unitLabel: 'pcs',
        state: 'EFFECTIVE',
        linkedByUserId: 'u-ana',
        linkedAt: AT,
        retiredAt: null,
        retireReasonCode: null,
    };
}

const ITEMS: StockItemPageWire = {
    items: [
        { externalItemId: 'ITEM-1', itemLabel: 'Desk, oak', unitCode: 'pcs', linkedProduct: { linkId: 'l-1', productId: 'p-desk', productName: 'Desk' } },
        { externalItemId: 'ITEM-2', itemLabel: null, unitCode: 'pcs', linkedProduct: null },
    ],
    nextCursor: null,
};

const LINKS_URL = `/api/t/acme${stockConnectionPath('c-1', 'links')}`;
const CONNECTION_URL = `/api/t/acme${stockConnectionPath('c-1')}`;
const ITEMS_PATH = stockItemsPath('c-1', { search: '', cursor: null });

/** What the server offers a workspace that holds CRM and not ERP. */
const CRM_ONLY: StockProviderValue[] = ['SYNTHETIC'];

function openSheet(detailOver: Partial<StockConnectionDetailWire> = {}, can: Partial<StockConnectionDetailWire['can']> = {}) {
    const onAll = [IN_USE, STOPPED];
    const opened = { ...IN_USE, ...detailOver };
    mockSwrStore.set(stockConnectionPath(opened.id), { providerOffered: true, ...opened, can: { edit: true, resume: false, link: true, ...can } });
    mockSwrStore.set(stockItemsPath(opened.id, { search: '', cursor: null }), ITEMS);
    render(<StockConnectionsClient initial={onAll} offered={CRM_ONLY} />);
    fireEvent.click(document.getElementById(`crm-stock-open-${opened.id}`)!);
    return screen.getByRole('dialog');
}

describe('the stock system’s connections', () => {
    it('lists every connection, in use or stopped, with when its deliveries were last read', () => {
        render(<StockConnectionsClient initial={[IN_USE, STOPPED]} offered={CRM_ONLY} />);
        const rows = within(document.getElementById('crm-stock-connections')!).getAllByRole('listitem');
        expect(rows).toHaveLength(2);
        expect(rows[0].textContent).toContain('Main stock');
        expect(rows[0].textContent).toContain('In use');
        expect(rows[0].textContent).toContain('Every new delivery and return was read.');
        expect(rows[1].textContent).toContain('Old stock');
        expect(rows[1].textContent).toContain('Not in use');
        expect(rows[1].textContent).toContain('Deliveries not read yet.');
    });

    it('says there is none yet, and offers adding one', () => {
        render(<StockConnectionsClient initial={[]} offered={CRM_ONLY} />);
        expect(screen.getByText('No stock system yet')).toBeTruthy();
        expect(document.getElementById('crm-stock-add')).toBeTruthy();
    });

    it('opens a connection beside the list with the stock system’s items and the product linked to each', () => {
        const sheet = openSheet();
        expect(mockSwrPaths).toContain(ITEMS_PATH);
        const items = within(document.getElementById('crm-stock-items')!).getAllByRole('listitem');
        expect(items[0].textContent).toContain('Desk, oak');
        expect(items[0].textContent).toContain('Linked to Desk');
        expect(within(items[0]).getByRole('button', { name: 'Unlink' })).toBeTruthy();
        // An item with no name is shown by its id, and a linked one offers no second link.
        expect(items[1].textContent).toContain('ITEM-2');
        expect(items[1].textContent).toContain('Not linked to a product');
        expect(within(items[1]).getByRole('button', { name: 'Link a product' })).toBeTruthy();
        expect(within(items[0]).queryByRole('button', { name: 'Link a product' })).toBeNull();
        expect(within(sheet).getByRole('button', { name: 'Stop using' })).toBeTruthy();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('links a product naming its current link, and sends a lost answer again under the same command id', async () => {
        openSheet();
        fireEvent.click(document.getElementById('crm-stock-link-ITEM-2')!);
        const modal = topDialog();
        // No product yet: the dialog asks for one before it sends anything.
        fireEvent.click(within(modal).getByRole('button', { name: 'Link' }));
        await flush();
        expect(within(modal).getByRole('alert').textContent).toBe('Choose a product.');
        expect(sent('POST', LINKS_URL)).toEqual([]);

        // The chair is linked to another item now: the dialog says so and names that link.
        const productLinkUrl = `/api/t/acme${stockProductLinkPath('c-1', 'p-chair')}`;
        answer('GET', productLinkUrl, async () => jsonResponse(200, { links: [stockLink('l-9', 'p-chair', 'Chair', 'ITEM-9')], nextCursor: null }));
        fireEvent.click(within(modal).getByTestId('crm-stock-link-product'));
        await flush();
        expect(document.getElementById('crm-stock-link-current')!.textContent).toBe('This product is linked to item ITEM-9 now. Linking replaces that link.');

        answer('POST', LINKS_URL, () => Promise.reject(new TypeError('network')));
        fireEvent.click(within(modal).getByRole('button', { name: 'Link' }));
        await flush();
        expect(within(modal).getByRole('alert').textContent).toBe('The change was not saved. Try again.');

        const linked = stockLink('l-10', 'p-chair', 'Chair', 'ITEM-2');
        answer('POST', LINKS_URL, async () => jsonResponse(200, { outcome: 'LINKED', link: linked, retired: stockLink('l-9', 'p-chair', 'Chair', 'ITEM-9'), replayed: true }));
        fireEvent.click(within(modal).getByRole('button', { name: 'Link' }));
        await flush();

        const [first, second] = sent('POST', LINKS_URL);
        expect(first).toEqual({ productId: 'p-chair', externalItemId: 'ITEM-2', expectedLinkId: 'l-9', commandId: first.commandId });
        expect(first.commandId).toMatch(/^stock-/);
        expect(second).toEqual(first);
        expect(document.getElementById('crm-stock-link-save')).toBeNull();
        expect(document.getElementById('crm-stock-sheet-notice')!.textContent).toBe('Chair is linked to item ITEM-2.');
        expect(mockRereads).toEqual(expect.arrayContaining([ITEMS_PATH, stockConnectionPath('c-1'), STOCK_CONNECTIONS_PATH]));
    });

    it('shows a link changed meanwhile, and the next attempt names it under a new command id', async () => {
        openSheet();
        fireEvent.click(document.getElementById('crm-stock-link-ITEM-2')!);
        const modal = topDialog();
        answer('GET', `/api/t/acme${stockProductLinkPath('c-1', 'p-chair')}`, async () => jsonResponse(200, { links: [], nextCursor: null }));
        fireEvent.click(within(modal).getByTestId('crm-stock-link-product'));
        await flush();
        expect(document.getElementById('crm-stock-link-current')).toBeNull();

        const now = stockLink('l-7', 'p-chair', 'Chair', 'ITEM-7');
        answer('POST', LINKS_URL, async () =>
            jsonResponse(409, { error: { message: 'The link was changed meanwhile.', details: { reason: 'CRM_STOCK_LINK_CHANGED', current: now } } }),
        );
        fireEvent.click(within(modal).getByRole('button', { name: 'Link' }));
        await flush();
        expect(document.getElementById('crm-stock-link-warning')!.textContent).toContain('changed meanwhile');
        expect(document.getElementById('crm-stock-link-current')!.textContent).toBe('This product is linked to item ITEM-7 now. Linking replaces that link.');

        answer('POST', LINKS_URL, async () =>
            jsonResponse(409, { error: { message: 'Another product is linked to that item.', details: { reason: 'CRM_STOCK_ITEM_TAKEN' } } }),
        );
        fireEvent.click(within(modal).getByRole('button', { name: 'Link' }));
        await flush();
        expect(within(modal).getByRole('alert').textContent).toBe('Another product is linked to this item. Unlink it first.');

        const [first, second] = sent('POST', LINKS_URL);
        expect(first.expectedLinkId).toBeNull();
        expect(second.expectedLinkId).toBe('l-7');
        expect(second.commandId).not.toBe(first.commandId);
        // The dialog stays open: nothing was linked.
        expect(document.getElementById('crm-stock-link-save')).toBeTruthy();
    });

    it('asks before unlinking, then sends the link on screen with no item', async () => {
        openSheet();
        fireEvent.click(document.getElementById('crm-stock-unlink-ITEM-1')!);
        await flush();
        const confirm = topDialog();
        expect(confirm.textContent).toContain('Desk will no longer be linked to item ITEM-1.');
        expect(sent('POST', LINKS_URL)).toEqual([]);
        answer('POST', LINKS_URL, async () => jsonResponse(200, { outcome: 'UNLINKED', link: null, retired: stockLink('l-1', 'p-desk', 'Desk', 'ITEM-1'), replayed: false }));
        fireEvent.click(within(confirm).getByRole('button', { name: 'Unlink product' }));
        await flush();
        const [request] = sent('POST', LINKS_URL);
        expect(request).toEqual({ productId: 'p-desk', externalItemId: null, expectedLinkId: 'l-1', commandId: request.commandId });
        expect(document.getElementById('crm-stock-sheet-notice')!.textContent).toBe('Desk is no longer linked.');
    });

    it('stops using a connection with the version on screen, and reads it again when it moved', async () => {
        const sheet = openSheet();
        answer('PATCH', CONNECTION_URL, async () =>
            jsonResponse(409, { error: { message: 'Changed meanwhile.', details: { reason: 'CRM_STALE_VERSION' } } }),
        );
        fireEvent.click(within(sheet).getByRole('button', { name: 'Stop using' }));
        await flush();
        expect(document.getElementById('crm-stock-sheet-notice')!.textContent).toBe(
            'It was changed meanwhile and is shown as it is now. Make the change again.',
        );
        expect(mockRereads).toContain(stockConnectionPath('c-1'));
        expect(mockRereads).not.toContain(STOCK_CONNECTIONS_PATH);

        const stopped = { ...IN_USE, disabledAt: AT, disabledByUserId: 'u-ana', version: 4, providerOffered: true, can: { edit: true, resume: true, link: false } };
        answer('PATCH', CONNECTION_URL, async () => jsonResponse(200, stopped));
        fireEvent.click(within(sheet).getByRole('button', { name: 'Stop using' }));
        await flush();
        expect(sent('PATCH', CONNECTION_URL)).toEqual([
            { expectedVersion: 3, disabled: true },
            { expectedVersion: 3, disabled: true },
        ]);
        expect(document.getElementById('crm-stock-sheet-notice')!.textContent).toBe(
            'The connection is no longer used. Its links and the movements already read are kept.',
        );
        // The list reads again; the stopped connection offers no items, and using it again.
        expect(mockRereads).toContain(STOCK_CONNECTIONS_PATH);
        expect(document.getElementById('crm-stock-items')).toBeNull();
        expect(within(sheet).getByRole('button', { name: 'Use again' })).toBeTruthy();
    });

    it('offers a stopped connection back only when no other is in use, and reads no items for it', () => {
        const sheet = openSheet(STOPPED, { resume: false, link: false });
        expect(document.getElementById('crm-stock-sheet-resume-held')!.textContent).toBe('Another connection is in use. Stop it first to use this one again.');
        expect(within(sheet).queryByRole('button', { name: 'Use again' })).toBeNull();
        expect(within(sheet).queryByRole('button', { name: 'Rename' })).toBeNull();
        expect(document.getElementById('crm-stock-items')).toBeNull();
        expect(mockSwrPaths).not.toContain(stockItemsPath('c-2', { search: '', cursor: null }));
    });

    it('offers ERP’s inventory only where the server does', () => {
        const { unmount } = render(<StockConnectionsClient initial={[]} offered={CRM_ONLY} />);
        fireEvent.click(document.getElementById('crm-stock-add')!);
        expect(document.getElementById('crm-stock-provider-SYNTHETIC')).toBeTruthy();
        expect(document.getElementById('crm-stock-provider-ERP_INVENTORY')).toBeNull();
        unmount();

        render(<StockConnectionsClient initial={[]} offered={['SYNTHETIC', 'ERP_INVENTORY']} />);
        fireEvent.click(document.getElementById('crm-stock-add')!);
        expect(document.getElementById('crm-stock-provider-ERP_INVENTORY')).toBeTruthy();
        expect(topDialog().textContent).toContain('ERP inventory');
    });

    it('says when the workspace cannot read a connection’s stock system now, and not that another is in use', () => {
        const sheet = openSheet({ ...STOPPED, provider: 'ERP_INVENTORY', providerOffered: false }, { resume: false, link: false });
        expect(document.getElementById('crm-stock-sheet-not-offered')!.textContent).toContain('cannot read this stock system now');
        expect(document.getElementById('crm-stock-sheet-resume-held')).toBeNull();
        expect(within(sheet).queryByRole('button', { name: 'Use again' })).toBeNull();
    });
});
