/**
 * The clerk's page (Inflect Business P25.2c), rendered at the API's edge:
 * what a scan does, what is sent, and that a refusal or a lost answer keeps
 * what was typed.
 *
 *   1. Receiving: a barcode, an item code, a lot's day and a serial number
 *      build one list; the list goes out whole, in the unit that was scanned,
 *      and the field keeps the focus.
 *   2. Each refusal a clerk meets reads as one plain sentence and the list
 *      stays. An answer that never came locks the list to the same command.
 *   3. Picking holds what is short first and sends only when all of it is.
 *   4. A frozen warehouse, or one another system keeps, offers no bench; a
 *      reader finds goods and moves none. No price is ever on the page.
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
    usePathname: () => '/t/acme/erp/warehouse',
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
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null, options?: { fallbackData?: unknown }) => {
        if (path) mockSwrPaths.push(path);
        return {
            data: path && mockSwrStore.has(path) ? mockSwrStore.get(path) : options?.fallbackData,
            error: undefined,
            isLoading: false,
            isValidating: false,
            mutate: () => Promise.resolve(),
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

import { WarehouseWorkClient } from '@/app/t/[tenantSlug]/(app)/erp/warehouse/WarehouseWorkClient';
import type { WorkDocument } from '@/app/t/[tenantSlug]/(app)/erp/warehouse/DocumentField';
import type { WarehouseJob } from '@/lib/erp/warehouse-work-ui';

const ACCESS = { view: true, warehouse: true, manage: false, approve: false, units: true, writesActive: true, userId: 'u-clerk' };
const WAREHOUSES = [
    { id: 'w1', warehouseCode: 'MAIN', warehouseLabel: 'Main store', status: 'ACTIVE', writer: 'ERP' as const },
    { id: 'w2', warehouseCode: 'SHOP', warehouseLabel: 'Shop', status: 'ACTIVE', writer: 'ERP' as const },
    { id: 'w3', warehouseCode: 'OLD', warehouseLabel: 'Old depot', status: 'ACTIVE', writer: 'EXTERNAL' as const },
];
const BINS = [
    { id: 'bin-a', binCode: 'A1', binUse: 'STORAGE', active: true, version: 1 },
    { id: 'bin-q', binCode: 'Q1', binUse: 'QUARANTINE', active: true, version: 1 },
];
const PCS = { id: 'u-pcs', unitCode: 'PCS', unitLabel: 'Piece', quantityDecimals: 0 };
const BOX = { id: 'u-box', unitCode: 'BOX', unitLabel: 'Box', quantityDecimals: 0 };
const itemOf = (id: string, tracking = 'NONE', expiryTracked = false) => ({
    id, sku: id.toUpperCase(), itemLabel: `Item ${id}`, status: 'ACTIVE', unit: PCS, stockRule: { tracking, expiryTracked, version: 1 },
});
const ITEMS = { bolt: itemOf('bolt'), milk: itemOf('milk', 'LOT', true), saw: itemOf('saw', 'SERIAL') };

interface Sent { path: string; body: Record<string, unknown> }
let sent: Sent[];
let answers: Array<{ status: number; body: unknown } | 'lost'>;
let reservations: Record<string, unknown>[];

const respond = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body), headers: new Headers({ 'content-type': 'application/json' }) }) as unknown as Response;
const refusal = (reason: string, details: Record<string, unknown> = {}) => ({ status: 409, body: { error: { code: 'CONFLICT', message: `Server: ${reason}`, details: { reason, ...details } } } });

function read(url: string): Response {
    const { pathname, searchParams } = new URL(url, 'http://x');
    const path = pathname.replace('/api/t/acme', '');
    if (path === '/erp/inventory/barcodes/4006381333931') return respond(200, { barcode: '4006381333931', item: ITEMS.bolt, unit: BOX, ratio: { numerator: 12, denominator: 1 } });
    if (path.startsWith('/erp/inventory/barcodes/')) return respond(404, { error: { message: 'No item carries this barcode.' } });
    if (path === '/erp/inventory/items') {
        const ids = searchParams.get('ids')?.split(',');
        const q = searchParams.get('q')?.toUpperCase();
        return respond(200, { items: Object.values(ITEMS).filter((i) => (ids ? ids.includes(i.id) : i.sku.includes(q ?? ''))), nextCursor: null });
    }
    const item = Object.values(ITEMS).find((i) => path === `/erp/inventory/items/${i.id}`);
    if (item) return respond(200, { item, barcodes: [], conversions: item.id === 'bolt' ? [{ id: 'c1', active: true, unitId: BOX.id, numerator: 12, denominator: 1, unit: BOX }] : [] });
    if (path === '/erp/inventory/reservations') return respond(200, { items: reservations, nextCursor: null });
    throw new Error(`unexpected read ${path}`);
}

beforeEach(() => {
    mockSwrStore.clear();
    sent = [];
    answers = [];
    reservations = [];
    window.history.replaceState(null, '', '/t/acme/erp/warehouse');
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
        if (!init?.method || init.method === 'GET') return read(String(url));
        sent.push({ path: String(url).replace('/api/t/acme', ''), body: JSON.parse(String(init.body)) });
        const answer = answers.shift();
        if (!answer) throw new Error('no answer planned');
        if (answer === 'lost') throw new TypeError('Failed to fetch');
        return respond(answer.status, answer.body);
    }) as unknown as typeof fetch;
    for (const w of WAREHOUSES) {
        mockSwrStore.set(`/erp/inventory/warehouses/${w.id}`, { warehouse: { ...w, stockAuthority: w.writer ? { writer: w.writer } : null }, bins: BINS, authorities: [] });
    }
    const line = (id: string, itemId: string, remainingQuantity: string, lineNo: number) => ({ id, lineNo, itemId, remainingQuantity, unitPrice: '987.65' });
    mockSwrStore.set('/erp/purchasing/orders/po1', { id: 'po1', status: 'APPROVED', lines: [line('pl1', 'bolt', '24', 1), line('pl2', 'milk', '5', 2), line('pl3', 'saw', '2', 3)] });
    mockSwrStore.set('/erp/sales-orders/so1', { order: { id: 'so1', status: 'CONFIRMED', totalGross: '987.65', lines: [{ id: 'sl1', lineNo: 1, itemId: 'bolt', outstandingQuantity: '5', unitPrice: '987.65' }, { id: 'sl2', lineNo: 2, itemId: 'milk', outstandingQuantity: '3', unitPrice: '987.65' }] } });
});

async function open(job: WarehouseJob, document: WorkDocument | null = null, over: { warehouseId?: string; access?: Partial<typeof ACCESS> } = {}) {
    const view = render(<WarehouseWorkClient access={{ ...ACCESS, ...over.access }} warehouses={WAREHOUSES} initial={{ job, warehouseId: over.warehouseId ?? 'w1', document }} missing={false} />);
    await act(async () => undefined);
    return view;
}
const byId = (id: string): HTMLElement => {
    const el = document.getElementById(id);
    if (!el) throw new Error(`no #${id}`);
    return el;
};
async function scan(code: string, field = 'erp-receive-scan') {
    fireEvent.change(byId(field), { target: { value: code } });
    await act(async () => {
        fireEvent.submit(byId(field));
    });
    await act(async () => undefined);
}
/** Codes resolve one after another, so what a scan did is waited for. */
const said = (text: string) => waitFor(() => expect(byId('erp-receive-note')).toHaveTextContent(text));
const press = async (el: HTMLElement) => {
    await act(async () => {
        fireEvent.click(el);
    });
    await act(async () => undefined);
};
const entries = () => screen.queryAllByTestId('erp-work-entry');
const quantityOfEntry = (n: number) => within(entries()[n]).getByLabelText(/^Quantity/) as HTMLInputElement;

describe('receiving a purchase order', () => {
    const order = { kind: 'purchase' as const, id: 'po1' };
    const received = { status: 201, body: { movement: { id: 'm1', movementNumber: 41 }, order: {}, replayed: false } };

    it('turns scans into one list, keeps the focus, and sends it whole in the unit that was scanned', async () => {
        const { container } = await open('receive', order);
        await scan('a1');
        expect(byId('erp-receive-note')).toHaveTextContent('Next scans go into A1.');
        await scan('4006381333931');
        await scan('4006381333931');
        expect(entries()).toHaveLength(1);
        expect(quantityOfEntry(0).value).toBe('2');
        expect(byId('erp-receive-note')).toHaveTextContent('BOLT: 2 BOX');
        expect(document.activeElement).toBe(byId('erp-receive-scan'));
        expect((byId('erp-receive-scan') as HTMLInputElement).value).toBe('');
        expect(byId('erp-receive-lines')).toHaveTextContent('24 of 24 PCS on your list');

        await scan('MILK');
        await scan('SAW');
        const saw = entries()[0];
        await scan('sn-1', (within(saw).getByLabelText(/Scan a serial number/) as HTMLInputElement).id);
        // The lot and its day are not known yet, and nothing is sent without them.
        await press(byId('erp-receive-submit'));
        expect(sent).toEqual([]);
        expect(byId('erp-receive-error')).toBeInTheDocument();
        expect(within(entries()[1]).getByRole('alert')).toHaveTextContent('Enter the lot.');
        fireEvent.change(within(entries()[1]).getByLabelText(/^Lot/), { target: { value: 'L7' } });
        fireEvent.change(within(entries()[1]).getByTestId(/-expiry$/), { target: { value: '2027-05-31' } });

        answers.push(received);
        await press(byId('erp-receive-submit'));
        expect(sent).toEqual([{
            path: '/erp/purchasing/orders/po1/receipts',
            body: {
                commandId: expect.any(String),
                lines: [
                    { orderLineId: 'pl3', binId: 'bin-a', serialCodes: ['SN-1'] },
                    { orderLineId: 'pl2', binId: 'bin-a', quantity: '1', lotCode: 'L7', expiryDay: '2027-05-31' },
                    { orderLineId: 'pl1', binId: 'bin-a', quantity: '2', unitId: 'u-box' },
                ],
            },
        }]);
        expect(byId('erp-work-done')).toHaveTextContent('Taken in.');
        expect(entries()).toHaveLength(0);
        expect(container.textContent).not.toMatch(/987|price|cost|€/i);
    });

    it('takes a serial number or a lot scanned right after its item into that item', async () => {
        await open('receive', order);
        await scan('A1');
        await scan('MILK');
        await scan('l7');
        await said('Lot L7 on MILK.');
        expect((within(entries()[0]).getByLabelText(/^Lot/) as HTMLInputElement).value).toBe('L7');
        // The lot is named, so a second code there is not another one.
        await scan('L8');
        await said('has the code L8');
        await scan('SAW');
        await scan('sn-1');
        await said('SN-1 added to SAW.');
        expect(document.activeElement).toBe(byId('erp-receive-scan'));
        expect((byId('erp-receive-scan') as HTMLInputElement).value).toBe('');
        expect(within(entries()[0]).getByRole('list')).toHaveTextContent('SN-1');
        await scan('sn-1');
        await said('sn-1 is already on the list.');
        expect((byId('erp-receive-scan') as HTMLInputElement).value).toBe('sn-1');
        expect(entries()).toHaveLength(2);
    });

    it('says what a code it does not know is, and leaves it in the field to correct', async () => {
        await open('receive', order);
        await scan('NOPE-1');
        expect(byId('erp-receive-note')).toHaveTextContent('No item, lot, serial number or bin here has the code NOPE-1.');
        expect((byId('erp-receive-scan') as HTMLInputElement).value).toBe('NOPE-1');
        expect(entries()).toHaveLength(0);
    });

    it.each([
        ['ERP_WAREHOUSE_FROZEN', /The warehouse is frozen/],
        ['ERP_STOCK_SERIAL_ON_HAND', /A serial number of BOLT is already in stock/],
        ['ERP_STOCK_SERIAL_RECEIVED', /A serial number of BOLT was received before/],
        ['ERP_STOCK_LOT_EXPIRED', /The lot of BOLT is past its expiry day/],
        ['ERP_STOCK_INSUFFICIENT', /not enough free stock of BOLT/],
    ])('says %s in one sentence and keeps what was typed', async (reason, sentence) => {
        await open('receive', order);
        await scan('A1');
        await scan('BOLT');
        fireEvent.change(quantityOfEntry(0), { target: { value: '7' } });
        fireEvent.change(byId('erp-receive-reference'), { target: { value: 'DN-9' } });
        answers.push(refusal(reason, { itemSku: 'BOLT' }), received);
        await press(byId('erp-receive-submit'));
        expect(byId('erp-receive-error')).toHaveTextContent(sentence);
        expect(quantityOfEntry(0).value).toBe('7');
        expect(quantityOfEntry(0)).toBeEnabled();
        expect((byId('erp-receive-reference') as HTMLInputElement).value).toBe('DN-9');
        await press(byId('erp-receive-submit'));
        expect(sent[1].body).toEqual(sent[0].body);
    });

    it('locks a list whose answer was lost, and sends the very same command again', async () => {
        await open('receive', order);
        await scan('A1');
        await scan('BOLT');
        answers.push('lost', received);
        await press(byId('erp-receive-submit'));
        expect(byId('erp-receive-error')).toHaveTextContent('No answer arrived');
        expect(quantityOfEntry(0)).toBeDisabled();
        expect(byId('erp-receive-submit')).toHaveTextContent('Send again');
        await press(byId('erp-receive-submit'));
        expect(sent[1]).toEqual(sent[0]);
        expect(byId('erp-work-done')).toBeInTheDocument();
    });

    it('asks before a list that was not sent is left', async () => {
        await open('receive', order);
        await scan('BOLT');
        await press(byId('erp-work-job-transfer'));
        expect(screen.getAllByText('Discard this list?').length).toBeGreaterThan(0);
        await press(screen.getByRole('button', { name: 'Keep working' }));
        expect(entries()).toHaveLength(1);
        await press(byId('erp-work-job-transfer'));
        await press(screen.getByRole('button', { name: 'Discard list' }));
        await waitFor(() => expect(document.getElementById('erp-transfer')).toBeInTheDocument());
        expect(window.location.search).toBe('?job=transfer&warehouse=w1');
    });
});

describe('picking a sales order', () => {
    const order = { kind: 'sale' as const, id: 'so1' };
    const held = (id: string, over: Record<string, unknown> = {}) => ({ id, sourceLineId: 'sl1', itemId: 'bolt', binId: 'bin-a', binCode: 'A1', lotCode: null, serialCode: null, open: '2', ...over });

    it('holds what is short, then sends out all of it with the reservations it was given', async () => {
        reservations = [held('r1')];
        const { container } = await open('pick', order);
        await press(screen.getByRole('button', { name: 'Pick BOLT from A1' }));
        expect(quantityOfEntry(0).value).toBe('2');
        fireEvent.change(quantityOfEntry(0), { target: { value: '3' } });
        answers.push({ status: 201, body: {} }, { status: 201, body: { movement: { id: 'm2', movementNumber: 42 } } });
        const base = global.fetch;
        global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
            const answer = await (base as typeof fetch)(url, init);
            if (init?.method === 'POST' && String(url).endsWith('/reservations')) reservations = [held('r1'), held('r2', { open: '1' })];
            return answer;
        }) as unknown as typeof fetch;
        await press(byId('erp-pick-submit'));
        await waitFor(() => expect(document.getElementById('erp-work-done')).toBeInTheDocument());
        expect(sent.map((s) => [s.path, (s.body.lines ?? s.body.reservations)])).toEqual([
            ['/erp/sales-orders/so1/reservations', [{ lineId: 'sl1', binId: 'bin-a', quantity: '1' }]],
            ['/erp/sales-orders/so1/dispatches', [{ reservationId: 'r1', quantity: '2' }, { reservationId: 'r2', quantity: '1' }]],
        ]);
        expect(container.textContent).not.toMatch(/987|price|cost|€/i);
    });

    it('sends nothing while less could be held than was picked, and keeps the list', async () => {
        reservations = [held('r1')];
        await open('pick', order);
        await scan('BOLT', 'erp-pick-scan');
        fireEvent.change(quantityOfEntry(0), { target: { value: '5' } });
        answers.push({ status: 201, body: {} });
        await press(byId('erp-pick-submit'));
        await waitFor(() => expect(byId('erp-pick-error')).toHaveTextContent('There is less in stock than you picked.'));
        expect(sent.map((s) => s.path)).toEqual(['/erp/sales-orders/so1/reservations']);
        expect(quantityOfEntry(0).value).toBe('5');
    });

    it('says a lot is past its day as soon as it is typed', async () => {
        mockSwrStore.set('/erp/inventory/balances?warehouseId=w1&itemId=milk&limit=100', {
            items: [{ id: 'b1', binId: 'bin-a', binCode: 'A1', binUse: 'STORAGE', lotCode: 'L1', expiryDay: '2026-01-31', expired: true, onHand: '4', reserved: '0' }], nextCursor: null,
        });
        await open('pick', order);
        await scan('MILK', 'erp-pick-scan');
        fireEvent.change(within(entries()[0]).getByLabelText(/^Lot/), { target: { value: 'l1' } });
        expect(entries()[0]).toHaveTextContent(/Lot l1 expired on/);
    });
});

describe('where nothing may move', () => {
    it.each([['w3', /kept by another system/], ['w1', /is frozen/]])('offers no bench in %s and says why', async (warehouseId, sentence) => {
        if (warehouseId === 'w1') mockSwrStore.set('/erp/inventory/warehouses/w1', { warehouse: { ...WAREHOUSES[0], status: 'FROZEN', stockAuthority: { writer: 'ERP' } }, bins: BINS, authorities: [] });
        await open('receive', null, { warehouseId });
        expect(byId('erp-work-closed')).toHaveTextContent(sentence);
        expect(document.getElementById('erp-work-arrival')).toBeNull();
        expect(screen.queryByTestId('erp-work-arrival')).toBeNull();
    });

    it('lets a reader find goods, the warehouse they stand in first, and offers no other job', async () => {
        const figures = { onHand: '10', reserved: '4', quarantined: '0', expired: '0', available: '6' };
        mockSwrStore.set('/erp/inventory/availability?itemId=bolt', {
            item: { id: 'bolt', sku: 'BOLT', itemLabel: 'Item bolt', unitCode: 'PCS', tracking: 'NONE', expiryTracked: false },
            warehouses: [
                { warehouseId: 'w3', warehouseCode: 'OLD', warehouseLabel: 'Old depot', label: 'EXTERNAL', confirmedAt: null, figures: null, inTransit: null },
                { warehouseId: 'w1', warehouseCode: 'MAIN', warehouseLabel: 'Main store', label: 'LIVE', confirmedAt: null, figures, inTransit: '0' },
            ],
        });
        mockSwrStore.set('/erp/inventory/balances?itemId=bolt&limit=50', { items: [{ id: 'b1', warehouseId: 'w1', binCode: 'A1', binUse: 'STORAGE', lotCode: null, serialCode: null, expiryDay: null, expired: false, onHand: '10' }], nextCursor: null });
        await open('receive', null, { access: { warehouse: false } });
        expect(document.getElementById('erp-work-job-receive')).toBeNull();
        await scan('4006381333931', 'erp-find-scan');
        const [first, second] = screen.getAllByTestId('erp-find-warehouse');
        expect(first).toHaveTextContent('MAIN · Main store');
        expect(first).toHaveTextContent('6 PCS available of 10 on hand');
        expect(second).toHaveTextContent('Kept by another system');
        expect(second).not.toHaveTextContent('0 PCS');
        expect(byId('erp-find-result')).toHaveTextContent('4006381333931 is one BOX');
    });
});
