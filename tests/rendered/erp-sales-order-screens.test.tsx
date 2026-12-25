/**
 * The ERP sales order screens (Inflect Business P25.3d2), rendered.
 *
 *   1. The list offers "Order" only to somebody the server lets write one,
 *      and a new order goes out as the route takes it, once per opening.
 *   2. The sheet offers exactly the acts the server offers (`can`), shows
 *      each line's figures, and never a cost.
 *   3. A reservation that left part of the order without stock says so.
 *   4. A dispatch sends the reservations ticked, whole or in part, and keeps
 *      its command id when sent again; a stale one closes and says so.
 *   5. A customer return and an undelivered return are two acts, on two
 *      routes, each saying what the other is for.
 *   6. The month keeps its three lists apart and says nothing is filed.
 */
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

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
    usePathname: () => '/t/acme/erp/sales-orders',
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
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => mockToast }));

const mockSwrStore = new Map<string, unknown>();
const mockMutate = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null, options?: { fallbackData?: unknown }) => ({
        data: path && mockSwrStore.has(path) ? mockSwrStore.get(path) : options?.fallbackData,
        error: undefined, isLoading: false, isValidating: false,
        mutate: () => { mockMutate(path); return Promise.resolve(); },
    }),
}));

jest.mock('@/components/ui/combobox', () => ({
    Combobox: ({ id, options, selected, setSelected }: {
        id: string; options?: Array<{ value: string; label: string }>; selected: { value: string } | null;
        setSelected: (o: { value: string; label: string } | null) => void;
    }) => (
        <select data-testid={id} value={selected?.value ?? '__none'} onChange={(e) => setSelected((options ?? []).find((o) => o.value === e.target.value) ?? null)}>
            <option value="__none">—</option>
            {(options ?? []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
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

import { DeliveriesClient } from '@/app/t/[tenantSlug]/(app)/erp/sales-orders/deliveries/DeliveriesClient';
import { OutletsClient } from '@/app/t/[tenantSlug]/(app)/erp/sales-orders/outlets/OutletsClient';
import { SalesOrdersClient } from '@/app/t/[tenantSlug]/(app)/erp/sales-orders/SalesOrdersClient';
import { SalesOrderSheet } from '@/app/t/[tenantSlug]/(app)/erp/sales-orders/SalesOrderSheet';
import { OUTLET_LIST_PATH, salesOrderListPath, type DeliveryMonth, type OutletRow, type SalesOrderDetail } from '@/app/t/[tenantSlug]/(app)/erp/sales-orders/sales-orders-ui';

const NOTHING = {
    edit: false, confirm: false, cancel: false, releaseBeforeCancel: false, reserve: false, release: false, dispatch: false,
    returnFromCustomer: false, returnUndelivered: false, recordOutcome: false, close: false, releaseBeforeClose: false,
    confirmRule: null as string | null, confirmRefusal: null as string | null,
};
const LINE = {
    id: 'l1', lineNo: 1, itemId: 'i1', itemSku: 'BOLT', quantityText: '10', unitCode: 'pcs', unitPrice: '2.5', vatRateBp: 2000, netMinor: 2500,
    baseQuantity: '10', dispatchedQuantity: '4', deliveredQuantity: '3', returnedQuantity: '1', undeliveredQuantity: '0',
    reservedQuantity: '5', outstandingQuantity: '6', unreservedQuantity: '1', notSentQuantity: '0',
};

function detailOf(over: { can?: Partial<typeof NOTHING>; order?: Record<string, unknown>; movements?: unknown[] } = {}): SalesOrderDetail {
    return {
        order: {
            id: 'so1', orderNumber: 7, orderLabel: 'SO-0007', status: 'PARTIALLY_DISPATCHED', version: 3, customerId: 'c1', warehouseId: 'w1', outletId: null,
            outletRef: null, outletShopId: null, customerOrderRef: null, orderedDay: '2026-12-01', currency: 'EUR', pricesShown: true, netMinor: 2500, vatMinor: 500, grossMinor: 3000,
            byRate: [{ vatRateBp: 2000, netMinor: 2500, vatMinor: 500 }], confirmedAt: '2026-12-01T08:00:00.000Z', confirmRule: 'AUTHOR_ALLOWED', cancelledAt: null, cancelCode: null,
            closedAt: null, closeCode: null, orderClosingNote: null,
            lines: [LINE], ...over.order,
        },
        movements: { complete: true, items: over.movements ?? [] },
        invoiceRequests: [],
        desk: {
            customer: { id: 'c1', customerNumber: 'C-1', legalName: 'Borovets Ltd', status: 'ACTIVE' },
            warehouse: { id: 'w1', warehouseCode: 'SOF', warehouseLabel: 'Sofia', status: 'ACTIVE' },
            items: [{ id: 'i1', itemLabel: 'Bolt M8', baseUnitCode: 'pcs', quantityDecimals: 0, tracking: 'LOT', expiryTracked: false }],
            units: [{ id: 'u1', unitCode: 'pcs' }],
            held: [
                { reservationId: 'r1', lineId: 'l1', binCode: 'A1', lotCode: 'L1', serialCode: null, expiryDay: null, openQuantity: '3' },
                { reservationId: 'r2', lineId: 'l1', binCode: 'A2', lotCode: 'L2', serialCode: null, expiryDay: null, openQuantity: '2' },
            ],
            out: [{ lineId: 'l1', lotCode: 'L1', serialCode: null, quantity: '3' }],
            complete: true,
        },
        can: { ...NOTHING, ...over.can },
    } as unknown as SalesOrderDetail;
}

function respond(status: number, body: unknown) {
    return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)) } as Response);
}
const stale = { error: { code: 'CONFLICT', message: 'Changed since you read it.', details: { reason: 'ERP_STALE_VERSION' } } };

let fetchMock: jest.Mock;
beforeEach(() => {
    mockSwrStore.clear();
    mockMutate.mockClear();
    mockToast.success.mockClear();
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
});

const sent = (call = 0) => ({
    url: String(fetchMock.mock.calls[call][0]),
    body: JSON.parse(String((fetchMock.mock.calls[call][1] as RequestInit).body)) as Record<string, unknown>,
});
const el = (id: string) => document.getElementById(id) as HTMLElement;
const press = async (node: HTMLElement) => { await act(async () => { fireEvent.click(node); }); };
const choose = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } });

function openSheet(detail: SalesOrderDetail) {
    mockSwrStore.set('/erp/sales-orders/so1', detail);
    const onChanged = jest.fn();
    render(<SalesOrderSheet orderId="so1" onClose={jest.fn()} onChanged={onChanged} />);
    return onChanged;
}

describe('the order list', () => {
    const row = { ...detailOf().order, customerLabel: 'Borovets Ltd', warehouseCode: 'SOF' };
    const props = {
        initial: { items: [row], nextCursor: null } as never, initialPath: salesOrderListPath(undefined), initialFilters: {}, initialOrderId: null,
        canCreate: true, canManageOutlets: false, canSetConfirmRule: false,
    };

    it('offers writing an order, and the outlets, only to who may', () => {
        const { unmount } = render(<SalesOrdersClient {...props} />);
        expect(el('erp-sales-order-new')).toHaveTextContent(/^Sales order$/);
        expect(el('erp-sales-orders-outlets')).toBeNull();
        unmount();
        render(<SalesOrdersClient {...props} canCreate={false} canManageOutlets />);
        expect(el('erp-sales-order-new')).toBeNull();
        expect(el('erp-sales-orders-outlets')).toHaveAttribute('href', '/t/acme/erp/sales-orders/outlets');
    });

    it('writes a new order as the route takes it, with one command id however often it is sent', async () => {
        mockSwrStore.set('/erp/customers?status=ACTIVE&limit=50', { items: [{ id: 'c1', legalName: 'Borovets Ltd', customerNumber: 'C-1' }] });
        mockSwrStore.set('/erp/inventory/warehouses?limit=100', { items: [{ id: 'w1', warehouseCode: 'SOF', warehouseLabel: 'Sofia', status: 'ACTIVE' }] });
        mockSwrStore.set(OUTLET_LIST_PATH, { items: [], nextCursor: null });
        mockSwrStore.set('/erp/inventory/items?status=ACTIVE&limit=50', { items: [{ id: 'i1', sku: 'BOLT', itemLabel: 'Bolt M8' }] });
        fetchMock.mockReturnValueOnce(Promise.reject(new TypeError('offline'))).mockReturnValueOnce(respond(201, { order: { id: 'so1' } }));
        render(<SalesOrdersClient {...props} />);
        await press(el('erp-sales-order-new'));
        await press(el('erp-sales-order-form-confirm'));
        expect(fetchMock).not.toHaveBeenCalled();
        expect(el('erp-sales-order-form-error')).toBeInTheDocument();
        choose('erp-sales-order-customer', 'c1');
        choose('erp-sales-order-warehouse', 'w1');
        choose('erp-sales-order-item-1', 'i1');
        fireEvent.change(el('erp-sales-order-quantity-1'), { target: { value: '2,5' } });
        await press(el('erp-sales-order-form-confirm'));
        await press(el('erp-sales-order-form-confirm'));
        expect(sent(1).url).toBe('/api/t/acme/erp/sales-orders');
        expect(sent(1).body).toMatchObject({ customerId: 'c1', warehouseId: 'w1', lines: [{ itemId: 'i1', quantity: '2.5' }] });
        expect(sent(1).body.commandId).toBe(sent(0).body.commandId);
        expect(el('erp-sales-order-form')).toBeNull();
        expect(window.location.search).toBe('?order=so1');
    });

    it('lets a manager ask for a second person, sending the tolerances it read with their version', async () => {
        const { unmount } = render(<SalesOrdersClient {...props} />);
        expect(el('erp-sales-orders-confirm-rule')).toBeNull();
        unmount();
        mockSwrStore.set('/erp/purchasing/policy', { quantityToleranceBp: 100, priceToleranceBp: 200, amountToleranceMinor: 300, salesOrderSecondPerson: false, version: 4 });
        render(<SalesOrdersClient {...props} canSetConfirmRule />);
        await press(el('erp-sales-orders-confirm-rule'));
        await press(el('erp-sales-confirm-rule-second'));
        fetchMock.mockReturnValueOnce(respond(200, {}));
        await press(el('erp-sales-confirm-rule-dialog-confirm'));
        expect((fetchMock.mock.calls[0][1] as RequestInit).method).toBe('PUT');
        expect(sent().url).toBe('/api/t/acme/erp/purchasing/policy');
        expect(sent().body).toEqual({ expectedVersion: 4, quantityToleranceBp: 100, priceToleranceBp: 200, amountToleranceMinor: 300, salesOrderSecondPerson: true });
        expect(mockToast.success).toHaveBeenCalled();
    });
});

describe('somebody who only picks the goods', () => {
    const NO_PRICE = { pricesShown: false, netMinor: null, vatMinor: null, grossMinor: null, byRate: null };
    const LINES = { lines: [{ ...LINE, unitPrice: null, netMinor: null }] };

    it('reads the list without a price column and the order without a figure, and is told so: no zero', () => {
        const row = { ...detailOf({ order: { ...NO_PRICE, ...LINES } }).order, customerLabel: 'Borovets Ltd', warehouseCode: 'SOF' };
        const { unmount } = render(
            <SalesOrdersClient initial={{ items: [row], nextCursor: null } as never} initialPath={salesOrderListPath(undefined)} initialFilters={{}}
                initialOrderId={null} canCreate={false} canManageOutlets={false} canSetConfirmRule={false} />,
        );
        expect(screen.getByText('SO-0007')).toBeInTheDocument();
        expect(document.body.textContent).not.toMatch(/€|EUR|0[.,]00/);
        unmount();
        openSheet(detailOf({ order: { ...NO_PRICE, ...LINES } }));
        expect(el('erp-sales-order-prices-not-shown')).toHaveTextContent(/^Prices not shown$/);
        expect(el('erp-sales-order-gross')).toBeNull();
        expect(screen.getByTestId('erp-sales-order-line-1-toSend')).toHaveTextContent('6');
        expect(el('erp-sales-order-sheet').textContent).not.toMatch(/€|EUR|0[.,]00|null|NaN/);
    });
});

describe('one order', () => {
    it('shows what each line has held, sent, delivered and back, that sending moves stock and an invoice does not, and no cost', () => {
        openSheet(detailOf());
        const figure = (key: string) => screen.getByTestId(`erp-sales-order-line-1-${key}`).textContent;
        expect(['ordered', 'reserved', 'dispatched', 'delivered', 'returned', 'undelivered', 'toSend'].map(figure)).toEqual(['10', '5', '4', '3', '1', '0', '6']);
        expect(screen.getByTestId('erp-sales-order-line-1-short')).toHaveTextContent('1');
        expect(el('erp-sales-order-gross')).toHaveTextContent('€30.00');
        expect(el('erp-sales-order-stock-note')).toHaveTextContent(/an invoice does not/i);
        expect(el('erp-sales-order-sheet').textContent).not.toMatch(/\bcosts?\b/i);
    });

    it('offers the acts the server offers and no other', () => {
        openSheet(detailOf({ can: { dispatch: true, release: true } }));
        const offered = ['edit', 'confirm', 'reserve', 'dispatch', 'release', 'returnFromCustomer', 'returnUndelivered', 'cancel', 'close'].filter((a) => el(`erp-sales-order-act-${a}`));
        expect(offered).toEqual(['dispatch', 'release']);
    });

    it('says when a reservation left part of the order without stock', async () => {
        openSheet(detailOf({ can: { reserve: true } }));
        fetchMock.mockReturnValueOnce(respond(200, { order: { lines: [{ ...LINE, unreservedQuantity: '0.5' }] } }));
        await press(el('erp-sales-order-act-reserve'));
        await press(el('erp-sales-order-reserve-dialog-confirm'));
        expect(sent().body).toMatchObject({ lines: [{ lineId: 'l1', quantity: '1' }] });
        expect(el('erp-sales-order-short')).toBeInTheDocument();
    });

    it('sends what is ticked, in part where asked, and the same command again after a lost answer', async () => {
        const onChanged = openSheet(detailOf({ can: { dispatch: true } }));
        fetchMock.mockReturnValueOnce(Promise.reject(new TypeError('offline'))).mockReturnValueOnce(respond(201, { order: { lines: [LINE] } }));
        await press(el('erp-sales-order-act-dispatch'));
        fireEvent.change(el('erp-sales-order-held-r1-quantity'), { target: { value: '2' } });
        await press(el('erp-sales-order-held-r2'));
        await press(el('erp-sales-order-dispatch-dialog-confirm'));
        await press(el('erp-sales-order-dispatch-dialog-confirm'));
        expect(sent(1)).toEqual({
            url: '/api/t/acme/erp/sales-orders/so1/dispatches',
            body: { reservations: [{ reservationId: 'r1', quantity: '2' }], commandId: sent(0).body.commandId, documentRef: null },
        });
        expect(onChanged).toHaveBeenCalled();
        expect(el('erp-sales-order-dispatch-dialog')).toBeNull();
    });

    it('never sends more than is held', async () => {
        openSheet(detailOf({ can: { dispatch: true } }));
        await press(el('erp-sales-order-act-dispatch'));
        fireEvent.change(el('erp-sales-order-held-r1-quantity'), { target: { value: '4' } });
        await press(el('erp-sales-order-dispatch-dialog-confirm'));
        expect(fetchMock).not.toHaveBeenCalled();
        expect(el('erp-sales-order-dispatch-dialog-error')).toBeInTheDocument();
    });

    it('closes a dialog over an order somebody changed, reads it again and asks for the act again', async () => {
        const onChanged = openSheet(detailOf({ can: { confirm: true }, order: { status: 'DRAFT' } }));
        fetchMock.mockReturnValueOnce(respond(409, stale));
        await press(el('erp-sales-order-act-confirm'));
        await press(el('erp-sales-order-confirm-dialog-confirm'));
        expect(sent().body).toMatchObject({ expectedVersion: 3 });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(el('erp-sales-order-confirm-dialog')).toBeNull();
        expect(el('erp-sales-order-changed')).toBeInTheDocument();
        expect(mockMutate).toHaveBeenCalledWith('/erp/sales-orders/so1');
        expect(onChanged).toHaveBeenCalled();
        expect(mockToast.success).not.toHaveBeenCalled();
    });

    it.each([
        ['AUTHOR_ALLOWED', null, /whoever writes an order may confirm it/i],
        ['SECOND_PERSON', 'WROTE_IT', /you wrote/i],
        ['SECOND_PERSON', 'NOT_AN_APPROVER', /approv/i],
    ])('says who may confirm a draft under %s (%s)', (confirmRule, confirmRefusal, words) => {
        openSheet(detailOf({ can: { confirmRule, confirmRefusal, confirm: confirmRefusal === null }, order: { status: 'DRAFT', confirmedAt: null, confirmRule: null } }));
        expect(el('erp-sales-order-who-confirms')).toHaveTextContent(words);
        expect(Boolean(el('erp-sales-order-act-confirm'))).toBe(confirmRefusal === null);
    });

    it('closes an order with a reason, in words where the reason is another one, under one command', async () => {
        openSheet(detailOf({ can: { close: true } }));
        await press(el('erp-sales-order-act-close'));
        choose('erp-sales-order-close-code', 'OTHER');
        await press(el('erp-sales-order-close-dialog-confirm'));
        expect(fetchMock).not.toHaveBeenCalled();
        expect(el('erp-sales-order-close-dialog-error')).toBeInTheDocument();
        fireEvent.change(el('erp-sales-order-close-note'), { target: { value: 'Moved to another shop' } });
        fetchMock.mockReturnValueOnce(Promise.reject(new TypeError('offline'))).mockReturnValueOnce(respond(200, {}));
        await press(el('erp-sales-order-close-dialog-confirm'));
        await press(el('erp-sales-order-close-dialog-confirm'));
        expect(sent(1)).toEqual({
            url: '/api/t/acme/erp/sales-orders/so1/close',
            body: { expectedVersion: 3, commandId: sent(0).body.commandId, closeCode: 'OTHER', note: 'Moved to another shop' },
        });
        expect(el('erp-sales-order-close-dialog')).toBeNull();
    });

    it('shows a closed order’s remainder as not sent, with its reason, and says what to release before closing', () => {
        openSheet(detailOf({ can: { releaseBeforeClose: true } }));
        expect(el('erp-sales-order-release-first')).toBeInTheDocument();
        cleanup();
        openSheet(detailOf({ order: {
            status: 'CLOSED', closedAt: '2026-12-05T08:00:00.000Z', closeCode: 'OTHER', orderClosingNote: 'Moved to another shop',
            lines: [{ ...LINE, reservedQuantity: '0', outstandingQuantity: '0', unreservedQuantity: '0', notSentQuantity: '6' }],
        } }));
        expect(screen.getByTestId('erp-sales-order-line-1-notSent')).toHaveTextContent('6');
        expect(screen.queryByTestId('erp-sales-order-line-1-toSend')).toBeNull();
        expect(el('erp-sales-order-sheet')).toHaveTextContent('Moved to another shop');
    });

    it.each([
        ['returnFromCustomer', 'returns', '2'],
        ['returnUndelivered', 'undelivered-returns', '1'],
    ])('takes goods back by %s on its own route, up to what may come back that way', async (step, route, most) => {
        mockSwrStore.set('/erp/inventory/warehouses/w1', { bins: [{ id: 'b1', binCode: 'A1', binUse: 'STORAGE', active: true }, { id: 'b9', binCode: 'OLD', binUse: 'STORAGE', active: false }] });
        openSheet(detailOf({ can: { [step]: true } }));
        await press(el(`erp-sales-order-act-${step}`));
        const dialog = `erp-sales-order-${route}-dialog`;
        expect(within(screen.getByTestId('erp-sales-order-return-bin')).queryByText('OLD')).toBeNull();
        choose('erp-sales-order-return-bin', 'b1');
        await press(el('erp-sales-order-back-l1:L1:'));
        fireEvent.change(el('erp-sales-order-back-l1:L1:-quantity'), { target: { value: String(Number(most) + 1) } });
        await press(el(`${dialog}-confirm`));
        expect(fetchMock).not.toHaveBeenCalled();
        fireEvent.change(el('erp-sales-order-back-l1:L1:-quantity'), { target: { value: most } });
        fetchMock.mockReturnValueOnce(respond(201, {}));
        await press(el(`${dialog}-confirm`));
        expect(sent().url).toBe(`/api/t/acme/erp/sales-orders/so1/${route}`);
        expect(sent().body).toMatchObject({ lines: [{ lineId: 'l1', binId: 'b1', quantity: most, lotCode: 'L1' }] });
    });

    it('records what became of a dispatch, once, with its day', async () => {
        const dispatch = { id: 'm1', movementNumber: 12, kind: 'DISPATCH', occurredAt: '2026-12-02T10:00:00.000Z', documentRef: null, lineCount: 1, reversedByMovementId: null, outcome: null };
        const known = { ...dispatch, id: 'm0', movementNumber: 11, outcome: { outcome: 'DELIVERED', outcomeDay: '2026-12-02' } };
        openSheet(detailOf({ can: { recordOutcome: true }, movements: [dispatch, known] }));
        expect(el('erp-sales-order-outcome-11')).toBeNull();
        await press(el('erp-sales-order-outcome-12'));
        await press(el('erp-sales-order-outcome-dialog-confirm'));
        expect(fetchMock).not.toHaveBeenCalled();
        await press(el('erp-sales-order-outcome-UNDELIVERED'));
        choose('erp-sales-order-outcome-day', '2026-12-04');
        fetchMock.mockReturnValueOnce(respond(201, {}));
        await press(el('erp-sales-order-outcome-dialog-confirm'));
        expect(sent().body).toMatchObject({ movementId: 'm1', outcome: 'UNDELIVERED', outcomeDay: '2026-12-04' });
    });
});

const OUTLET = { id: 'o1', outletRef: 'web', outletLabel: 'Web shop', shopId: '1234567', alternativeRegimeFrom: '2026-10-01', alternativeRegimeTo: null, status: 'ACTIVE', version: 2 } as unknown as OutletRow;

describe('deliveries by month', () => {
    const moved = (orderLabel: string) => ({
        movementId: `m-${orderLabel}`, movementNumber: 5, orderId: 'so1', orderLabel, orderedDay: '2026-11-28', customerOrderRef: null, day: '2026-12-02', currency: 'EUR',
        lines: [{ lineId: 'l1', itemSku: 'BOLT', quantity: '4', orderedQuantity: '10', unitCode: 'pcs', unitPrice: '2.5', vatRateBp: 2000 }],
    });
    const month = {
        outlet: { id: 'o1', shopId: '1234567' }, month: '2026-12', days: { from: '2026-12-01', to: '2026-12-31' }, awaitingOutcome: 2, pricesShown: true,
        delivered: [moved('SO-0001')], customerReturns: [moved('SO-0002')], undelivered: [],
        recordedLate: {
            monthEndedOn: '2026-12-31', count: 0, delivered: [], customerReturns: [], undelivered: [], returnsUndone: [], dispatches: [],
            atMonthEnd: { delivered: 1, customerReturns: 1, undelivered: 0 },
        },
    } as unknown as DeliveryMonth;

    it('keeps the three lists apart, names what still waits, and says nothing is filed from here', () => {
        render(<DeliveriesClient outlets={[OUTLET]} thisMonth="2026-12" initialOutletId="o1" initialMonth="2026-12" initial={month} canManageOutlets={false} />);
        expect(within(el('erp-deliveries-delivered')).getByRole('link')).toHaveTextContent('SO-0001');
        expect(within(el('erp-deliveries-customerReturns')).getByRole('link')).toHaveTextContent('SO-0002');
        expect(within(el('erp-deliveries-undelivered')).queryByRole('link')).toBeNull();
        expect(el('erp-deliveries-awaiting')).toBeInTheDocument();
        expect(el('erp-deliveries-not-filed')).toHaveTextContent(/nothing is filed/i);
        expect([el('erp-deliveries-late-notice'), el('erp-deliveries-late')]).toEqual([null, null]);
    });

    it('names what was recorded after the month ended, with what each list held then', () => {
        const late = (label: string) => ({ ...moved(label), recordedAt: '2027-01-04T08:00:00.000Z', recordedDay: '2027-01-04' });
        const seen = {
            ...month,
            recordedLate: { ...month.recordedLate, count: 3, delivered: [late('SO-0001')], dispatches: [late('SO-0001')], returnsUndone: [late('SO-0009')], atMonthEnd: { delivered: 0, customerReturns: 2, undelivered: 0 } },
        } as unknown as DeliveryMonth;
        render(<DeliveriesClient outlets={[OUTLET]} thisMonth="2027-01" initialOutletId="o1" initialMonth="2026-12" initial={seen} canManageOutlets={false} />);
        expect(el('erp-deliveries-late-notice')).toHaveTextContent('December 2026');
        const said = within(el('erp-deliveries-late-effect')).getAllByRole('listitem').map((li) => li.textContent);
        expect(said).toEqual(['Delivered orders: 0 when the month ended, 1 now.', 'Customer returns: 2 when the month ended, 1 now.']);
        expect(el('erp-deliveries-late-delivered')).toHaveTextContent(/SO-0001.*Recorded .*2027/);
        expect(el('erp-deliveries-late-returnsUndone')).toHaveTextContent('SO-0009');
        expect(el('erp-deliveries-late-customerReturns')).toBeNull();
        // The month's own lists are as they were.
        expect(within(el('erp-deliveries-delivered')).getAllByRole('link')).toHaveLength(1);
        expect(el('erp-deliveries-delivered')).not.toHaveTextContent('Recorded');
    });

    it('keeps the VAT rate and says the prices are not shown, for somebody who reads none', () => {
        const [m] = month.delivered;
        const seen = { ...month, pricesShown: false, customerReturns: [], delivered: [{ ...m, lines: m.lines.map((l) => ({ ...l, unitPrice: null, lineNetMinor: null })) }] };
        render(<DeliveriesClient outlets={[OUTLET]} thisMonth="2026-12" initialOutletId="o1" initialMonth="2026-12" initial={seen} canManageOutlets={false} />);
        expect(el('erp-deliveries-prices-not-shown')).toHaveTextContent('Prices not shown');
        expect(el('erp-deliveries-delivered')).toHaveTextContent('VAT 20%');
        expect(el('erp-deliveries-delivered').textContent).not.toMatch(/EUR|€|null/);
    });

    it('reads another month under the same outlet and keeps the choice in the URL', () => {
        render(<DeliveriesClient outlets={[OUTLET]} thisMonth="2026-12" initialOutletId="o1" initialMonth="2026-12" initial={month} canManageOutlets={false} />);
        mockSwrStore.set('/erp/outlets/o1/deliveries?month=2026-11', { ...month, delivered: [], customerReturns: [], awaitingOutcome: 0 });
        choose('erp-deliveries-month', '2026-11');
        expect(within(el('erp-deliveries-delivered')).queryByRole('link')).toBeNull();
        expect(window.location.search).toContain('month=2026-11');
    });

    it('offers no figures when no outlet is in the regime', () => {
        render(<DeliveriesClient outlets={[]} thisMonth="2026-12" initialOutletId={null} initialMonth={null} initial={null} canManageOutlets />);
        expect(el('erp-deliveries-delivered')).toBeNull();
        expect(screen.getByRole('link', { name: 'Outlets' })).toHaveAttribute('href', '/t/acme/erp/sales-orders/outlets');
    });
});

describe('outlets', () => {
    it('saves an edit as its changes over the version read', async () => {
        render(<OutletsClient initial={{ items: [OUTLET], nextCursor: null }} initialPath={OUTLET_LIST_PATH} />);
        await press(screen.getByText('web'));
        expect(el('erp-outlet-ref')).toBeDisabled();
        fireEvent.change(el('erp-outlet-label'), { target: { value: 'Online shop' } });
        fetchMock.mockReturnValueOnce(respond(200, {}));
        await press(el('erp-outlet-form-confirm'));
        expect(sent()).toEqual({ url: '/api/t/acme/erp/outlets/o1', body: { outletLabel: 'Online shop', expectedVersion: 2 } });
    });
});
