/**
 * The stock page (Inflect Business P25.2c), rendered at the API's edge: what
 * a figure is said to be, and which acts are offered.
 *
 *   1. A frozen warehouse's figures carry when they were last confirmed. A
 *      warehouse another system keeps is named and shows no figure at all.
 *   2. An item's sheet says where its stock lies, for whom it is held and
 *      which lot is past its day. No price is on it.
 *   3. What one person prepared is decided by another: Approve, Write off and
 *      Unfreeze appear only where the server says so, an approval names what
 *      was on screen, and a stale refusal reads it again and sends nothing.
 *   4. While writes are paused, and for a reader, nothing is offered.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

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

const mockPush = jest.fn();
const mockRefresh = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: mockPush, replace: jest.fn(), refresh: mockRefresh, back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/erp/inventory',
    useSearchParams: () => new URLSearchParams(''),
}));

jest.mock('@/lib/tenant-context-provider', () => {
    const context = { tenantSlug: 'acme' };
    const apiUrl = (path: string) => `/api/t/acme${path}`;
    return {
        ...jest.requireActual('@/lib/tenant-context-provider'),
        useTenantContext: () => context,
        useTenantHref: () => (path: string) => `/t/acme${path}`,
        useTenantApiUrl: () => apiUrl,
    };
});

const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), message: jest.fn(), dismiss: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToast: () => mockToast,
}));

const mockSwrStore = new Map<string, unknown>();
const mockSwrPaths: string[] = [];
const mockMutated: string[] = [];
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null, options?: { fallbackData?: unknown }) => {
        if (path) mockSwrPaths.push(path);
        return {
            data: path && mockSwrStore.has(path) ? mockSwrStore.get(path) : options?.fallbackData,
            error: undefined,
            isLoading: false,
            isValidating: false,
            mutate: () => {
                if (path) mockMutated.push(path);
                return Promise.resolve();
            },
        };
    },
}));

jest.mock('@/components/ui/combobox', () => ({
    Combobox: ({
        id,
        options,
        selected,
        setSelected,
    }: {
        id: string;
        options: Array<{ value: string; label: string }>;
        selected: { value: string } | null;
        setSelected: (o: { value: string; label: string } | null) => void;
    }) => (
        <select data-testid={id} value={selected?.value ?? '__none'} onChange={(e) => setSelected(options.find((o) => o.value === e.target.value) ?? null)}>
            <option value="__none">—</option>
            {options.map((o) => (
                <option key={o.value} value={o.value}>
                    {o.label}
                </option>
            ))}
        </select>
    ),
}));

jest.mock('@/components/ui/date-picker/date-picker', () => ({
    DatePicker: ({ id, onChange }: { id: string; onChange: (d: Date | null) => void }) => (
        <input data-testid={id} onChange={(e) => onChange(e.target.value ? new Date(`${e.target.value}T00:00:00`) : null)} />
    ),
}));

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

jest.mock('@/components/ui/user-combobox', () => ({
    useTenantMembers: () => ({ data: [{ id: 'u-ana', name: 'Ana', email: 'ana@example.com' }, { id: 'u-bo', name: 'Bo', email: 'bo@example.com' }] }),
}));

import { InventoryClient, type InventoryFirstPage } from '@/app/t/[tenantSlug]/(app)/erp/inventory/InventoryClient';
import { inventoryPath, type InventoryView } from '@/lib/erp/inventory-ui';
import { formatDateTime } from '@inflect/ui/lib/format-date';

const ACCESS = { view: true, warehouse: true, manage: true, approve: true, units: true, writesActive: true, userId: 'u-bo' };
const READER = { ...ACCESS, warehouse: false, manage: false, approve: false, units: false };
const WAREHOUSES = [
    { id: 'w1', warehouseCode: 'MAIN', warehouseLabel: 'Main store', status: 'ACTIVE', writer: 'ERP' as const },
    { id: 'w2', warehouseCode: 'COLD', warehouseLabel: 'Cold store', status: 'FROZEN', writer: 'ERP' as const },
    { id: 'w3', warehouseCode: 'OLD', warehouseLabel: 'Old depot', status: 'ACTIVE', writer: 'EXTERNAL' as const },
];
const CONFIRMED = '2026-12-20T08:15:00.000Z';
const row = (warehouseId: string, code: string, label: string, confirmedAt: string | null) => ({
    id: `i1:${warehouseId}`, itemId: 'i1', sku: 'BOLT', itemLabel: 'Bolt M8', unitCode: 'PCS', warehouseId, warehouseCode: code, warehouseLabel: code,
    label, confirmedAt, onHand: '40', reserved: '15', available: '20', quarantined: '5', expired: '0', inTransit: '7',
});
const OVERVIEW = {
    items: [row('w1', 'MAIN', 'CURRENT', null), row('w2', 'COLD', 'FROZEN', CONFIRMED)],
    nextCursor: null,
    external: [{ warehouseId: 'w3', warehouseCode: 'OLD', warehouseLabel: 'Old depot', externalSystem: 'Depot 5' }],
};
const page = (items: unknown[]) => ({ items, nextCursor: null });

let sent: { path: string; body: Record<string, unknown> }[];
let answer: { status: number; body: unknown };
const respond = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body), headers: new Headers({ 'content-type': 'application/json' }) }) as unknown as Response;

beforeEach(() => {
    mockSwrStore.clear();
    mockSwrPaths.length = 0;
    mockMutated.length = 0;
    mockPush.mockClear();
    sent = [];
    answer = { status: 200, body: {} };
    window.history.replaceState(null, '', '/t/acme/erp/inventory');
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
        if (!init?.method || init.method === 'GET') return respond(200, page([]));
        sent.push({ path: String(url).replace('/api/t/acme', ''), body: JSON.parse(String(init.body)) });
        return respond(answer.status, answer.body);
    }) as unknown as typeof fetch;
});

async function open(view: InventoryView, first: unknown, over: { access?: typeof ACCESS; open?: string; filters?: Record<string, string> } = {}) {
    render(
        <InventoryClient
            view={view}
            access={over.access ?? ACCESS}
            warehouses={WAREHOUSES}
            initial={{ path: inventoryPath(view, over.filters ?? {}), page: first as InventoryFirstPage }}
            serverFilters={over.filters ?? {}}
            initialOpen={over.open ?? null}
        />,
    );
    // Every view but the first is loaded when it is asked for.
    await waitFor(() => expect(document.getElementById('erp-inventory-view-stock')).not.toBeNull());
    await act(async () => undefined);
}
const byId = (id: string): HTMLElement => {
    const el = document.getElementById(id);
    if (!el) throw new Error(`no #${id}`);
    return el;
};
const press = async (el: HTMLElement) => {
    await act(async () => {
        fireEvent.click(el);
    });
    await act(async () => undefined);
};

describe('the stock list', () => {
    it('labels a frozen warehouse with when its figures were confirmed, and names one kept elsewhere without a figure', async () => {
        await open('stock', OVERVIEW);
        const table = byId('erp-inventory-stock-table');
        expect(within(table).getByText(`Frozen, last confirmed ${formatDateTime(CONFIRMED)}`)).toBeInTheDocument();
        expect(within(table).getAllByText('20 PCS')).toHaveLength(2);
        expect(within(table).getAllByText('7 PCS')).toHaveLength(2);
        expect(within(table).queryByText('OLD')).toBeNull();
        expect(byId('erp-inventory-external')).toHaveTextContent('OLD · Old depot: its stock is kept in Depot 5.');
    });

    it('opens an item on a row and writes it into the address, so a link opens it again', async () => {
        mockSwrStore.set('/erp/inventory/availability?itemId=i1', {
            item: { id: 'i1', sku: 'BOLT', itemLabel: 'Bolt M8', unitCode: 'PCS' },
            warehouses: [
                { warehouseId: 'w2', warehouseCode: 'COLD', warehouseLabel: 'Cold store', label: 'FROZEN', confirmedAt: CONFIRMED, figures: { onHand: '40', reserved: '15', available: '20', quarantined: '5', expired: '3' }, inTransit: '7' },
                { warehouseId: 'w3', warehouseCode: 'OLD', warehouseLabel: 'Old depot', label: 'EXTERNAL', confirmedAt: null, figures: null, inTransit: null },
            ],
        });
        mockSwrStore.set('/erp/inventory/balances?itemId=i1&limit=50', page([
            { id: 'b1', warehouseCode: 'COLD', binCode: 'A1', binUse: 'STORAGE', lotCode: 'L-9', expiryDay: '2026-12-01', serialCode: null, expired: true, onHand: '3', reserved: '0' },
            { id: 'b2', warehouseCode: 'COLD', binCode: 'Q1', binUse: 'QUARANTINE', lotCode: null, expiryDay: null, serialCode: 'SN-77', expired: false, onHand: '1', reserved: '0' },
        ]));
        mockSwrStore.set('/erp/inventory/reservations?itemId=i1&limit=50', page([{ id: 'r1', orderReference: 'SO-0012', sourceKind: 'SALES_ORDER', binCode: 'A1', open: '15' }]));
        mockSwrStore.set('/erp/inventory/movements?itemId=i1&limit=10', page([{ id: 'm1', movementNumber: 41, kind: 'RECEIPT', occurredAt: CONFIRMED }]));
        await open('stock', OVERVIEW);
        await press(within(byId('erp-inventory-stock-table')).getAllByText('BOLT')[0]);
        expect(window.location.search).toBe('?open=i1');

        const [cold, old] = screen.getAllByTestId('erp-item-warehouse');
        expect(cold).toHaveTextContent(`Frozen, last confirmed ${formatDateTime(CONFIRMED)}`);
        expect(old).toHaveTextContent('no figure is shown');
        expect(old).not.toHaveTextContent('PCS');
        const [lot, serial] = screen.getAllByTestId('erp-item-place');
        expect(lot).toHaveTextContent('L-9');
        expect(lot).toHaveTextContent('Expired');
        expect(serial).toHaveTextContent('SN-77');
        expect(screen.getByTestId('erp-item-reservation')).toHaveTextContent('SO-0012');
        expect(document.body.textContent).not.toMatch(/€|EUR|cost|price/i);
    });

    it('takes the warehouse along to a section that filters by one', async () => {
        await open('stock', OVERVIEW, { filters: { warehouse: 'w2' } });
        await press(byId('erp-inventory-view-transfers'));
        await press(byId('erp-inventory-view-items'));
        expect(mockPush.mock.calls.map(([to]) => to)).toEqual(['/t/acme/erp/inventory?view=transfers&warehouse=w2', '/t/acme/erp/inventory?view=items']);
    });
});

const correction = (can: { approve: boolean; reject: boolean }) => ({
    id: 'c1', correctionNumber: 7, warehouseId: 'w1', reasonCode: 'DAMAGE', status: 'PREPARED', occurredAt: CONFIRMED, supportRef: 'CNT-4', contentHash: 'hash-1',
    preparedByUserId: 'u-ana', preparedAt: CONFIRMED, decidedByUserId: null, decidedAt: null, movementId: null, can,
    lines: [{ lineNo: 1, itemId: 'i1', binId: 'b1', quantity: '2', direction: 'OUT', lotCode: null, expiryDay: null, serialCode: null }],
});

describe('a correction waits for a second person', () => {
    const list = page([correction({ approve: true, reject: true })]);
    const opened = { open: 'c1' };

    it('approves what is on screen, by its hash', async () => {
        mockSwrStore.set('/erp/inventory/corrections/c1', correction({ approve: true, reject: true }));
        await open('corrections', list, opened);
        expect(await screen.findByText('CNT-4')).toBeInTheDocument();
        await press(byId('erp-inventory-correction-approve'));
        await press(byId('erp-inventory-correction-decision-confirm'));
        expect(sent).toEqual([{ path: '/erp/inventory/corrections/c1/decision', body: { decision: 'APPROVE', contentHash: 'hash-1' } }]);
        expect(document.getElementById('erp-inventory-correction-decision')).toBeNull();
    });

    it('reads a stale one again and leaves the decision to the person', async () => {
        mockSwrStore.set('/erp/inventory/corrections/c1', correction({ approve: true, reject: true }));
        answer = { status: 409, body: { error: { code: 'CONFLICT', message: 'x', details: { reason: 'ERP_STALE_VERSION' } } } };
        await open('corrections', list, opened);
        await screen.findByText('CNT-4');
        await press(byId('erp-inventory-correction-approve'));
        await press(byId('erp-inventory-correction-decision-confirm'));
        expect(byId('erp-inventory-correction-decision-error')).toHaveTextContent('Somebody changed this meanwhile.');
        expect(mockMutated).toContain('/erp/inventory/corrections/c1');
        expect(sent).toHaveLength(1);
    });

    it('tells whoever prepared it that another person decides, and offers no approval', async () => {
        mockSwrStore.set('/erp/inventory/corrections/c1', correction({ approve: false, reject: false }));
        await open('corrections', list, opened);
        expect(await screen.findByText(/did not prepare this decides it/)).toBeInTheDocument();
        expect(document.getElementById('erp-inventory-correction-approve')).toBeNull();
    });

    it('offers no approval and no new correction while writes are paused', async () => {
        mockSwrStore.set('/erp/inventory/corrections/c1', correction({ approve: true, reject: true }));
        await open('corrections', list, { ...opened, access: { ...ACCESS, writesActive: false } });
        await screen.findByText('CNT-4');
        expect(document.getElementById('erp-inventory-correction-approve')).toBeNull();
        expect(document.getElementById('erp-inventory-new-correction')).toBeNull();
        expect(byId('erp-inventory-paused')).toHaveTextContent('New stock movements are paused.');
    });
});

const missing = (can: { resolve: boolean; writeOff: boolean }) => ({
    id: 'e1', exceptionNumber: 3, transferId: 't1', transferNumber: 12, itemId: 'i1', itemSku: 'BOLT', unitCode: 'PCS', quantity: '2', state: 'OPEN', outcome: null,
    fromWarehouseId: 'w1', fromWarehouseCode: 'MAIN', warehouseId: 'w2', warehouseCode: 'COLD', lotCode: null, serialCode: null,
    reportedByUserId: 'u-ana', reportedAt: CONFIRMED, resolvedByUserId: null, resolvedAt: null, taskId: null, can,
});
const outcomes = () => within(screen.getByTestId('erp-inventory-outcome')).getAllByRole('option').map((o) => (o as HTMLOptionElement).value).filter((v) => v !== '__none');

describe('units missing on a transfer', () => {
    const bins = [{ id: 'bin-a', binCode: 'A1', binUse: 'STORAGE', active: true, version: 1 }];
    beforeEach(() => {
        for (const w of ['w1', 'w2']) mockSwrStore.set(`/erp/inventory/warehouses/${w}`, { warehouse: { id: w }, bins });
    });

    it('offers a write-off only to a second person', async () => {
        mockSwrStore.set('/erp/inventory/exceptions/e1', missing({ resolve: true, writeOff: false }));
        await open('exceptions', page([missing({ resolve: true, writeOff: false })]), { open: 'e1' });
        expect(await screen.findByText(/did not report them missing/)).toBeInTheDocument();
        await press(byId('erp-inventory-resolve'));
        expect(outcomes()).toEqual(['FOUND', 'RETURNED_TO_SOURCE']);
    });

    it('sends the outcome with the bin, and asks for the bin first', async () => {
        mockSwrStore.set('/erp/inventory/exceptions/e1', missing({ resolve: true, writeOff: true }));
        await open('exceptions', page([missing({ resolve: true, writeOff: true })]), { open: 'e1' });
        await waitFor(() => byId('erp-inventory-resolve'));
        await press(byId('erp-inventory-resolve'));
        expect(outcomes()).toEqual(['FOUND', 'RETURNED_TO_SOURCE', 'WRITTEN_OFF']);
        fireEvent.change(screen.getByTestId('erp-inventory-outcome'), { target: { value: 'WRITTEN_OFF' } });
        await press(byId('erp-inventory-resolution-confirm'));
        expect(byId('erp-inventory-resolution-error')).toHaveTextContent('Choose a bin.');
        fireEvent.change(screen.getByTestId('erp-inventory-outcome-bin'), { target: { value: 'bin-a' } });
        await press(byId('erp-inventory-resolution-confirm'));
        expect(sent).toEqual([{ path: '/erp/inventory/exceptions/e1/resolution', body: { commandId: expect.any(String), outcome: 'WRITTEN_OFF', binId: 'bin-a' } }]);
    });
});

describe('a frozen warehouse', () => {
    const frozen = {
        id: 'w2', warehouseCode: 'COLD', warehouseLabel: 'Cold store', status: 'FROZEN', version: 4, frozenByUserId: 'u-ana', frozenAt: CONFIRMED, freezeCode: null,
        lastUnfrozenAt: null, stockAuthority: { writer: 'ERP', validFrom: CONFIRMED, externalSystem: null },
    };
    async function openWarehouse(access: typeof ACCESS) {
        mockSwrStore.set('/erp/inventory/warehouses/w2', { warehouse: frozen, bins: [] });
        mockSwrStore.set('/erp/inventory/warehouses/w2/recovery', undefined);
        await open('warehouses', page([frozen]), { open: 'w2', access });
        await waitFor(() => byId('erp-inventory-frozen'));
    }

    it('is unfrozen by another approver, not by whoever froze it', async () => {
        await openWarehouse(ACCESS);
        expect(byId('erp-inventory-frozen')).toHaveTextContent('Frozen by Ana');
        expect(document.getElementById('erp-inventory-warehouse-unfreeze')).not.toBeNull();
        expect(document.getElementById('erp-inventory-warehouse-freeze')).toBeNull();
    });

    it('tells the person who froze it that somebody else unfreezes it', async () => {
        await openWarehouse({ ...ACCESS, userId: 'u-ana' });
        expect(byId('erp-inventory-frozen')).toHaveTextContent('Another person has to unfreeze it.');
        expect(document.getElementById('erp-inventory-warehouse-unfreeze')).toBeNull();
    });

    it('offers a reader nothing', async () => {
        await openWarehouse(READER);
        expect(document.getElementById('erp-inventory-warehouse-acts')).toBeNull();
        expect(document.getElementById('erp-inventory-new-bin')).toBeNull();
        expect(document.getElementById('erp-inventory-new-warehouse')).toBeNull();
    });
});
