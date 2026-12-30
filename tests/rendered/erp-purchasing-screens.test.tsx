/**
 * The ERP purchasing screens (Inflect Business P25.3d1).
 *
 *   1. The order list offers "Order" only to a person who may buy, and a new
 *      order's lines take the supplier's unit, price and least quantity from
 *      its terms, under one command id kept across a retry.
 *   2. An order's sheet offers exactly the acts the server offers (`can`),
 *      shows ordered, received, returned and still expected, and names who
 *      decides. Approval names the version and the content on screen; when the
 *      order moved, it is read again and nothing is approved.
 *   3. Goods are received line by line, and an over-receipt says how much is
 *      still expected.
 *   4. A reorder suggestion makes an order only while the need stands, and is
 *      dismissed only with a reason.
 *   5. A bill's lines start empty and are typed; a bill held by its match says
 *      it is blocked from posting; its proposer is offered no acceptance.
 *   6. A bill that waits because its supplier has an open order is listed with
 *      those orders; what it is for is said under one command id, and a second
 *      person confirms it by version.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

// next-intl is ESM; this also evaluates the flat plurals the catalogue uses.
jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const resolve = (ns: string, key: string): unknown =>
        `${ns}.${key}`.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), en);
    const PLURAL = /\{(\w+),\s*plural,((?:\s*(?:=\d+|one|other)\s*\{[^{}]*\})+)\s*\}/g;
    const format = (text: string, params: Record<string, unknown>) =>
        text
            .replace(PLURAL, (_block: string, name: string, forms: string) => {
                const n = Number(params[name]);
                const byKey = new Map([...forms.matchAll(/(=\d+|one|other)\s*\{([^{}]*)\}/g)].map((m) => [m[1], m[2]]));
                return (byKey.get(`=${n}`) ?? (n === 1 ? byKey.get('one') : undefined) ?? byKey.get('other') ?? '').replace(/#/g, String(n));
            })
            .replace(/\{(\w+)\}/g, (raw: string, name: string) => (name in params ? String(params[name]) : raw));
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, params: Record<string, unknown> = {}) => {
            const text = resolve(ns, key);
            return typeof text === 'string' ? format(text, params) : key;
        };
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/erp/purchasing',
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

const mockMembers = [
    { id: 'u-ana', name: 'Ana Petrova', email: 'ana@example.test' },
    { id: 'u-ivan', name: 'Ivan Kolev', email: 'ivan@example.test' },
];
jest.mock('@/components/ui/user-combobox', () => ({ useTenantMembers: () => ({ data: mockMembers }) }));

const mockSwrStore = new Map<string, unknown>();
const mockReread = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null, options?: { fallbackData?: unknown }) => ({
        data: path && mockSwrStore.has(path) ? mockSwrStore.get(path) : options?.fallbackData,
        error: undefined,
        isLoading: false,
        isValidating: false,
        mutate: () => {
            mockReread(path);
            return Promise.resolve();
        },
    }),
}));

jest.mock('@/components/ui/combobox', () => ({
    Combobox: ({
        id,
        options = [],
        selected,
        setSelected,
        onOpenChange,
    }: {
        id: string;
        options?: Array<{ value: string; label: string }>;
        selected: { value: string } | null;
        setSelected: (o: { value: string; label: string } | null) => void;
        onOpenChange?: (open: boolean) => void;
    }) => (
        <select
            data-testid={id}
            value={selected?.value ?? '__none'}
            onFocus={() => onOpenChange?.(true)}
            onChange={(e) => setSelected(options.find((o) => o.value === e.target.value) ?? null)}
        >
            <option value="__none">—</option>
            {selected && !options.some((o) => o.value === selected.value) && <option value={selected.value}>{selected.value}</option>}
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
        <input data-testid={id} onChange={(e) => onChange(e.target.value ? new Date(`${e.target.value}T00:00:00Z`) : null)} />
    ),
}));

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { PurchaseOrdersClient } from '@/app/t/[tenantSlug]/(app)/erp/purchasing/PurchaseOrdersClient';
import { PurchaseOrderSheet } from '@/app/t/[tenantSlug]/(app)/erp/purchasing/PurchaseOrderSheet';
import { PurchaseOrderModal } from '@/app/t/[tenantSlug]/(app)/erp/purchasing/PurchaseOrderModal';
import { ReorderProposalSheet } from '@/app/t/[tenantSlug]/(app)/erp/purchasing/reorder/ReorderProposalSheet';
import { BillMatchSheet } from '@/app/t/[tenantSlug]/(app)/erp/purchasing/bill-matches/BillMatchSheet';
import { BillsWaiting } from '@/app/t/[tenantSlug]/(app)/erp/purchasing/bill-matches/BillsWaiting';
import { MatchBillModal } from '@/app/t/[tenantSlug]/(app)/erp/purchasing/bill-matches/MatchBillModal';
import { purchaseOrderListPath } from '@/lib/erp/purchasing-ui';

type Desk = React.ComponentProps<typeof PurchaseOrdersClient>['desk'];

const byId = (id: string) => document.getElementById(id);
const click = async (id: string) => {
    await act(async () => {
        fireEvent.click(byId(id) as HTMLElement);
    });
};
const typeIn = (id: string, value: string) => fireEvent.change(byId(id) as HTMLElement, { target: { value } });
const choose = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } });

const fetchMock = jest.fn();
/** What `fetch` answers: jsdom has no `Response`. */
const respond = (status: number, body: unknown) =>
    Promise.resolve({
        ok: status < 400, status, headers: new Headers({ 'content-type': 'application/json' }),
        json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)),
    });
const sent = (n: number) => ({ url: fetchMock.mock.calls[n][0] as string, body: JSON.parse((fetchMock.mock.calls[n][1] as { body: string }).body) as Record<string, unknown> });

function desk(over: { purchase?: boolean } = {}): Desk {
    return {
        userId: 'u-me',
        can: { purchase: over.purchase ?? true, approve: false, manage: false },
        suppliers: [{ id: 's1', supplierNumber: 7, legalName: 'Balkan Paper', currency: 'EUR' }],
        moreSuppliers: false,
        warehouses: [{ id: 'w1', warehouseCode: 'MAIN', warehouseLabel: 'Main store', status: 'ACTIVE' }],
        approvers: [{ id: 'u-ana', label: 'Ana Petrova' }, { id: 'u-me', label: 'Me' }],
        buyers: [{ id: 'u-me', label: 'Me' }],
    } as unknown as Desk;
}

const NOTHING = { edit: false, submit: false, approve: false, sendBack: false, cancel: false, close: false, receive: false, returnGoods: false };

function order(over: Record<string, unknown> = {}) {
    return {
        id: 'o1', orderNumber: 12, orderLabel: 'PO-0012', supplierId: 's1', warehouseId: 'w1', status: 'SUBMITTED', currency: 'EUR',
        expectedDay: '2026-04-20', pricesShown: true, netMinor: 120000, vatMinor: 24000, grossMinor: 144000, lineCount: 1, revision: 1, revisedByUserId: null, version: 5, contentHash: 'c'.repeat(64),
        createdByUserId: 'u-ivan', createdAt: '2026-04-01T09:00:00.000Z', submittedByUserId: 'u-ivan', submittedAt: '2026-04-02T09:00:00.000Z',
        approvedByUserId: null, approvedAt: null, returnedByUserId: null, returnedAt: null, decisionCode: null,
        endedByUserId: null, endedAt: null, cancelCode: null, closeCode: null, approverUserId: 'u-ana', stockBlock: null,
        supplier: { id: 's1', supplierNumber: 7, legalName: 'Balkan Paper' },
        warehouse: { id: 'w1', warehouseCode: 'MAIN', warehouseLabel: 'Main store', status: 'ACTIVE' },
        byRate: [], receipts: [], moreReceipts: false,
        lines: [
            {
                id: 'l1', lineNo: 1, itemId: 'i1', quantityText: '10', unitCode: 'BOX', unitId: 'unit-box', unitPrice: '120', vatRateBp: 2000, netMinor: 120000,
                supplierSku: null, baseQuantity: '100', receivedQuantity: '60', returnedQuantity: '5', remainingQuantity: '45', keptQuantity: '55',
                item: { sku: 'PAPER-A4', itemLabel: 'Paper A4', unit: { id: 'unit-pc', unitCode: 'PCS', quantityDecimals: 0 }, tracking: 'NONE', expiryTracked: false },
            },
        ],
        can: NOTHING,
        ...over,
    };
}
const openOrder = (over: Record<string, unknown>) => {
    mockSwrStore.set('/erp/purchasing/orders/o1', order(over));
    render(<PurchaseOrderSheet orderId="o1" desk={desk()} onClose={jest.fn()} onChanged={jest.fn()} />);
};

beforeEach(() => {
    jest.clearAllMocks();
    fetchMock.mockReset();
    mockSwrStore.clear();
    global.fetch = fetchMock as unknown as typeof fetch;
});

describe('the purchase orders', () => {
    const list = (over: { purchase?: boolean }, of: Record<string, unknown> = {}) => {
        const row = { ...order(of), lines: undefined };
        const path = purchaseOrderListPath({});
        render(<PurchaseOrdersClient desk={desk(over)} initial={{ items: [row as never], nextCursor: null }} initialPath={path} serverFilters={{}} initialOrderId={null} />);
    };

    it('names the supplier, the status and the total in the order’s currency, and offers "Order" to a buyer', () => {
        list({});
        const table = byId('erp-purchase-orders-table') as HTMLElement;
        expect(within(table).getByText('PO-0012')).toBeTruthy();
        expect(within(table).getByText('Balkan Paper')).toBeTruthy();
        expect(within(table).getByText('Waits for approval')).toBeTruthy();
        expect(within(table).getByText('€1,200.00')).toBeTruthy();
        expect(byId('erp-purchase-order-new')?.textContent).toContain('Order');
    });

    it('leaves the total out for somebody who reads no price, and says so on the order: no figure, no zero', () => {
        const NO_PRICE = { pricesShown: false, netMinor: null, vatMinor: null, grossMinor: null, byRate: null, contentHash: null };
        list({ purchase: false }, NO_PRICE);
        const table = byId('erp-purchase-orders-table') as HTMLElement;
        expect(within(table).getByText('PO-0012')).toBeTruthy();
        expect(table.textContent).not.toMatch(/€|Without VAT/);
        const [line] = order().lines;
        openOrder({ ...NO_PRICE, lines: [{ ...line, unitPrice: null, netMinor: null }] });
        expect(byId('erp-purchase-order-prices-not-shown')?.textContent).toBe('Prices not shown');
        expect(byId('erp-purchase-order-totals')).toBeNull();
        const text = byId('erp-purchase-order-sheet')?.textContent ?? '';
        expect(text).toContain('PAPER-A4');
        expect(text).not.toMatch(/€|0[.,]00|null|NaN/);
    });

    it('offers no new order to a reader', () => {
        list({ purchase: false });
        expect(byId('erp-purchase-order-new')).toBeNull();
    });

    it('fills a line from the supplier’s terms and keeps one command id when it is sent again', async () => {
        const term = {
            itemId: 'i1', purchaseUnitId: 'unit-box', purchaseUnit: { unitCode: 'BOX' }, unitPrice: '118.5', currency: 'EUR', minQuantity: '5', leadTimeDays: 7,
        };
        fetchMock.mockImplementationOnce(() => respond(200, { items: [term], nextCursor: null }));
        mockSwrStore.set('/erp/inventory/items?status=ACTIVE&limit=50', {
            items: [{ id: 'i1', sku: 'PAPER-A4', itemLabel: 'Paper A4', unit: { id: 'unit-pc', unitCode: 'PCS' } }],
        });
        const onDone = jest.fn();
        render(<PurchaseOrderModal desk={desk()} order={null} open onClose={jest.fn()} onDone={onDone} />);

        await act(async () => choose('erp-purchase-supplier', 's1'));
        expect(fetchMock.mock.calls[0][0]).toContain('/erp/purchasing/supplier-terms?supplierId=s1&active=true');
        fireEvent.focus(screen.getByTestId('erp-purchase-line-item-0'));
        await act(async () => choose('erp-purchase-line-item-0', 'i1'));
        expect((byId('erp-purchase-line-quantity-0') as HTMLInputElement).value).toBe('5');
        expect((byId('erp-purchase-line-price-0') as HTMLInputElement).value).toBe('118.5');
        expect((screen.getByTestId('erp-purchase-line-unit-0') as HTMLSelectElement).value).toBe('unit-box');
        expect(byId('erp-purchase-estimate')?.textContent).toContain('€592.50');

        await click('erp-purchase-save');
        expect(byId('erp-purchase-form-error')?.textContent).toBe('Choose the day the goods are expected.');
        choose('erp-purchase-expected', '2026-05-04');

        fetchMock.mockImplementationOnce(() => Promise.reject(new TypeError('network')));
        await click('erp-purchase-save');
        expect(onDone).not.toHaveBeenCalled();
        expect(byId('erp-purchase-form-error')?.textContent).toBe('The order could not be saved. Try again.');
        fetchMock.mockImplementationOnce(() => respond(201, { order: { id: 'o-new' } }));
        await click('erp-purchase-save');

        expect(sent(1).body).toEqual({
            commandId: expect.any(String), supplierId: 's1', warehouseId: 'w1', currency: 'EUR', expectedDay: '2026-05-04',
            lines: [{ itemId: 'i1', quantity: '5', unitPrice: '118.5', unitId: 'unit-box' }],
        });
        expect(sent(2).body.commandId).toBe(sent(1).body.commandId);
        expect(onDone).toHaveBeenCalledWith('o-new');
    });
});

describe('one purchase order', () => {
    const ACTS: Record<keyof typeof NOTHING, string> = {
        edit: 'erp-purchase-order-edit', submit: 'erp-purchase-order-submit', approve: 'erp-purchase-order-approve', sendBack: 'erp-purchase-order-send-back',
        cancel: 'erp-purchase-order-cancel', close: 'erp-purchase-order-close', receive: 'erp-purchase-order-receive', returnGoods: 'erp-purchase-order-return',
    };

    it('shows the figures, whom it waits for, and no act the server does not offer', () => {
        openOrder({});
        for (const id of Object.values(ACTS)) expect(byId(id)).toBeNull();
        expect(screen.getByTestId('erp-purchase-order-fact-decidedBy').textContent).toBe('Ana Petrova');
        expect(screen.getByTestId('erp-purchase-order-line-ordered').textContent).toBe('100 PCS');
        expect(screen.getByTestId('erp-purchase-order-line-received').textContent).toBe('60 PCS');
        expect(screen.getByTestId('erp-purchase-order-line-returned').textContent).toBe('5 PCS');
        expect(screen.getByTestId('erp-purchase-order-line-remaining').textContent).toBe('45 PCS');
        expect(byId('erp-purchase-order-totals')?.textContent).toContain('€1,440.00');
    });

    it.each(Object.entries(ACTS))('offers %s where the server offers it, and nothing else', (act_, id) => {
        openOrder({ can: { ...NOTHING, [act_]: true } });
        expect(Object.values(ACTS).filter((other) => byId(other) !== null)).toEqual([id]);
    });

    it('approves the content on screen, and reads the order again when it moved', async () => {
        openOrder({ can: { ...NOTHING, approve: true } });
        await click('erp-purchase-order-approve');
        fetchMock.mockImplementationOnce(() => respond(409, { error: { message: 'Moved.', details: { reason: 'ERP_PURCHASE_ORDER_CONTENT_CHANGED' } } }));
        await click('erp-purchase-approve-confirm');
        expect(sent(0)).toEqual({ url: '/api/t/acme/erp/purchasing/orders/o1/approve', body: { expectedVersion: 5, expectedContentHash: 'c'.repeat(64) } });
        expect(byId('erp-purchase-approve-error')?.textContent).toContain('The order changed since you opened this.');
        expect(mockReread).toHaveBeenCalledWith('/erp/purchasing/orders/o1');
        expect(mockToast.success).not.toHaveBeenCalled();
    });

    it('submits to another person who may approve, never to the reader', async () => {
        openOrder({ status: 'DRAFT', can: { ...NOTHING, submit: true } });
        await click('erp-purchase-order-submit');
        const people = within(screen.getByTestId('erp-purchase-approver')).getAllByRole('option').map((o) => o.textContent);
        expect(people).toEqual(['—', 'Ana Petrova']);
        fetchMock.mockImplementationOnce(() => respond(200, { id: 'o1' }));
        await click('erp-purchase-submit-confirm');
        expect(sent(0)).toEqual({ url: '/api/t/acme/erp/purchasing/orders/o1/submit', body: { expectedVersion: 5, approverUserId: 'u-ana' } });
    });

    it('does not offer whoever last edited the order as its approver, and says who that was', async () => {
        openOrder({ status: 'DRAFT', revision: 2, revisedByUserId: 'u-ana', can: { ...NOTHING, submit: true } });
        expect(screen.getByTestId('erp-purchase-order-fact-revised').textContent).toBe('Ana Petrova');
        await click('erp-purchase-order-submit');
        expect(within(screen.getByTestId('erp-purchase-approver')).getAllByRole('option').map((o) => o.textContent)).toEqual(['—']);
    });

    it('sends an order back only with a reason', async () => {
        openOrder({ can: { ...NOTHING, sendBack: true } });
        await click('erp-purchase-order-send-back');
        await click('erp-purchase-sendBack-submit');
        expect(byId('erp-purchase-sendBack-error')?.textContent).toBe('Choose a reason.');
        expect(fetchMock).not.toHaveBeenCalled();
        const code = (within(screen.getByTestId('erp-purchase-sendBack-reason')).getAllByRole('option')[1] as HTMLOptionElement).value;
        choose('erp-purchase-sendBack-reason', code);
        fetchMock.mockImplementationOnce(() => respond(200, { id: 'o1' }));
        await click('erp-purchase-sendBack-submit');
        expect(sent(0)).toEqual({ url: '/api/t/acme/erp/purchasing/orders/o1/return', body: { expectedVersion: 5, decisionCode: code } });
    });

    it('receives what arrived, and says how much is still expected when it is too much', async () => {
        mockSwrStore.set('/erp/inventory/warehouses/w1', { bins: [{ id: 'bin-a', binCode: 'A-01', binUse: 'STORAGE', active: true }] });
        openOrder({ status: 'PARTIALLY_RECEIVED', can: { ...NOTHING, receive: true } });
        await click('erp-purchase-order-receive');
        typeIn('erp-goods-document', 'DN-88');
        typeIn('erp-goods-quantity-0', '50');
        fetchMock.mockImplementationOnce(() =>
            respond(409, { error: { message: 'Too much.', details: { reason: 'ERP_PURCHASE_ORDER_OVER_RECEIPT', lineNo: 1, remaining: '45' } } }),
        );
        await click('erp-goods-submit');
        expect(sent(0).url).toBe('/api/t/acme/erp/purchasing/orders/o1/receipts');
        expect(sent(0).body).toEqual({
            commandId: expect.any(String), documentRef: 'DN-88', lines: [{ orderLineId: 'l1', binId: 'bin-a', quantity: '50', unitId: 'unit-pc' }],
        });
        expect(byId('erp-goods-error')?.textContent).toBe('Line 1 is more than was ordered. At most 45 is still expected.');
    });

    it('says why goods cannot move', () => {
        openOrder({ status: 'APPROVED', stockBlock: 'EXTERNAL' });
        expect(byId('erp-purchase-order-stock-block')?.textContent).toContain('Stock is kept in another system');
        expect(byId('erp-purchase-order-receive')).toBeNull();
    });
});

describe('one reorder suggestion', () => {
    const suggestion = (current: Record<string, unknown> | null) => ({
        id: 'r1', proposalLabel: 'RP-0003', status: 'OPEN', version: 2, availableQuantity: '4', inboundQuantity: '0', reorderPoint: '10', suggestedQuantity: '50',
        orderQuantityText: '5', orderUnitCode: 'BOX', figuresAt: '2026-04-01T09:00:00.000Z', requestedByUserId: 'u-ivan', decidedAt: null, decidedByUserId: null,
        dismissCode: null, purchaseOrderId: null, item: { sku: 'PAPER-A4', itemLabel: 'Paper A4', unit: { unitCode: 'PCS' } },
        warehouse: { warehouseLabel: 'Main store' }, supplier: { legalName: 'Balkan Paper' }, current,
    });
    const openSuggestion = (current: Record<string, unknown> | null, mayDecide = true) => {
        mockSwrStore.set('/erp/purchasing/reorder-proposals/r1', suggestion(current));
        render(<ReorderProposalSheet proposalId="r1" mayDecide={mayDecide} onClose={jest.fn()} onChanged={jest.fn()} />);
    };

    it('shows what the suggestion was made from beside the figures now, and offers an order while the need stands', () => {
        openSuggestion({ available: '3', inbound: '0', reorderPoint: '10', suggestedQuantity: '50', needed: true });
        expect(byId('erp-reorder-suggested')?.textContent).toBe('5 BOX');
        expect(byId('erp-reorder-figures')?.textContent).toContain('4 PCS');
        expect(screen.getByTestId('erp-reorder-now-available').textContent).toContain('3 PCS');
        expect(byId('erp-reorder-order')).not.toBeNull();
    });

    it('offers no order once there is enough again, and says so', () => {
        openSuggestion({ available: '80', inbound: '0', reorderPoint: '10', suggestedQuantity: null, needed: false });
        expect(byId('erp-reorder-order')).toBeNull();
        expect(byId('erp-reorder-need-gone')).not.toBeNull();
        expect(byId('erp-reorder-dismiss')).not.toBeNull();
    });

    it('offers nothing to a reader', () => {
        openSuggestion({ available: '3', inbound: '0', reorderPoint: '10', suggestedQuantity: '50', needed: true }, false);
        expect(byId('erp-reorder-order')).toBeNull();
        expect(byId('erp-reorder-dismiss')).toBeNull();
    });

    it('is dismissed with a reason and the version on screen', async () => {
        openSuggestion(null);
        expect(byId('erp-reorder-no-current')).not.toBeNull();
        await click('erp-reorder-dismiss');
        await click('erp-reorder-dismiss-submit');
        expect(fetchMock).not.toHaveBeenCalled();
        const code = (within(screen.getByTestId('erp-reorder-dismiss-reason')).getAllByRole('option')[1] as HTMLOptionElement).value;
        choose('erp-reorder-dismiss-reason', code);
        fetchMock.mockImplementationOnce(() => respond(200, { id: 'r1' }));
        await click('erp-reorder-dismiss-submit');
        expect(sent(0)).toEqual({ url: '/api/t/acme/erp/purchasing/reorder-proposals/r1/dismiss', body: { expectedVersion: 2, dismissCode: code } });
    });
});

describe('a bill and its order', () => {
    const match = (over: Record<string, unknown> = {}) => ({
        id: 'm1', billId: 'b1', purchaseOrderId: 'o1', billNumber: 'INV-501', orderLabel: 'PO-0012', state: 'BLOCKED', live: true, posted: false, outdated: false, version: 1, revision: 1,
        flags: ['PRICE'], currency: 'EUR', billNetMinor: 130000, matchedNetMinor: 130000, quantityToleranceBp: 0, priceToleranceBp: 100, amountToleranceMinor: 500,
        proposedByUserId: 'u-ivan', createdAt: '2026-04-10T09:00:00.000Z', reviewedAt: null, reviewedByUserId: null, reviewCode: null, dueDay: '2026-05-10',
        supplier: { legalName: 'Balkan Paper' },
        lines: [
            {
                id: 'ml1', purchaseOrderLineId: 'l1', orderedQuantity: '100', receivedQuantity: '55', alreadyBilledQuantity: '0', billedQuantity: '50',
                billedQuantityText: '5', unitCode: 'BOX', expectedNetMinor: 60000, billedNetMinor: 65000, flags: ['PRICE'],
                item: { itemLabel: 'Paper A4', unit: { unitCode: 'PCS' } },
            },
        ],
        can: { accept: false, dispute: false, rematch: false },
        ...over,
    });
    const openMatch = (over: Record<string, unknown>) => {
        mockSwrStore.set('/erp/purchasing/bill-matches/m1', match(over));
        render(<BillMatchSheet matchId="m1" onClose={jest.fn()} onChanged={jest.fn()} onRematch={jest.fn()} />);
    };

    it('labels a held bill as blocked from posting and names what differs on the line', () => {
        openMatch({});
        const held = byId('erp-bill-match-held') as HTMLElement;
        expect(held.textContent).toContain('Blocked from posting');
        expect(held.textContent).toContain('It cannot be posted until another person accepts it.');
        const line = screen.getByTestId('erp-bill-match-line');
        expect(within(line).getByTestId('erp-bill-match-line-ordered').textContent).toBe('100 PCS');
        expect(within(line).getByTestId('erp-bill-match-line-received').textContent).toBe('55 PCS');
        expect(within(line).getByTestId('erp-bill-match-line-billed').textContent).toBe('50 PCS');
        expect(within(line).getByTestId('erp-bill-match-line-billedNet').textContent).toBe('€650.00');
        expect(byId('erp-bill-match-accept')).toBeNull();
        expect(byId('erp-bill-match-dispute')).toBeNull();
    });

    it('does not call an accepted or a posted bill blocked', () => {
        openMatch({ state: 'ACCEPTED' });
        expect(byId('erp-bill-match-held')).toBeNull();
    });

    it.each([
        ['MATCHED', 'Compare the bill with the order again before it is posted.'],
        ['ACCEPTED', 'Dispute the comparison first'],
    ])('says that a %s bill whose goods have left the order is blocked, and what to do', (state, words) => {
        openMatch({ state, outdated: true, flags: [] });
        const held = byId('erp-bill-match-held') as HTMLElement;
        expect(held.textContent).toContain('Blocked from posting');
        expect(held.textContent).toContain(words);
    });

    it('accepts with a reason and the version on screen', async () => {
        openMatch({ can: { accept: true, dispute: true, rematch: false } });
        await click('erp-bill-match-accept');
        const code = (within(screen.getByTestId('erp-bill-match-accept-reason')).getAllByRole('option')[1] as HTMLOptionElement).value;
        choose('erp-bill-match-accept-reason', code);
        fetchMock.mockImplementationOnce(() => respond(200, { id: 'm1' }));
        await click('erp-bill-match-accept-submit');
        expect(sent(0)).toEqual({ url: '/api/t/acme/erp/purchasing/bill-matches/m1/decision', body: { decision: 'ACCEPT', expectedVersion: 1, reviewCode: code } });
    });

    it('starts with nothing filled in and sends what was typed from the bill', async () => {
        mockSwrStore.set('/erp/purchasing/bills-to-match', {
            items: [
                {
                    id: 'b1', billNumber: 'INV-501', supplierId: 's1', supplier: { legalName: 'Balkan Paper' }, documentDay: '2026-04-10', dueDay: '2026-05-10',
                    currency: 'EUR', netMinor: 60000, match: { id: 'm0', revision: 2, state: 'BLOCKED', purchaseOrderId: 'o1' },
                },
            ],
            more: false,
        });
        mockSwrStore.set(purchaseOrderListPath({ supplier: 's1' }), { items: [order({ status: 'PARTIALLY_RECEIVED' })], nextCursor: null });
        mockSwrStore.set('/erp/purchasing/orders/o1', order({ status: 'PARTIALLY_RECEIVED' }));
        const onDone = jest.fn();
        render(<MatchBillModal desk={desk()} start={{ billId: null, purchaseOrderId: null }} onClose={jest.fn()} onDone={onDone} onStale={jest.fn()} />);
        choose('erp-bill-match-bill', 'b1');
        choose('erp-bill-match-order', 'o1');
        expect((byId('erp-bill-match-quantity-1') as HTMLInputElement).value).toBe('');
        expect((byId('erp-bill-match-net-1') as HTMLInputElement).value).toBe('');
        await click('erp-bill-match-save');
        expect(byId('erp-bill-match-form-error')?.textContent).toBe('Type at least one line of the bill.');

        typeIn('erp-bill-match-quantity-1', '5');
        typeIn('erp-bill-match-net-1', '600,00');
        expect(byId('erp-bill-match-sum')?.textContent).toBe('Typed €600.00 of €600.00 without VAT');
        fetchMock.mockImplementationOnce(() => respond(201, { match: { id: 'm9' } }));
        await click('erp-bill-match-save');
        expect(sent(0)).toEqual({
            url: '/api/t/acme/erp/purchasing/bill-matches',
            body: { billId: 'b1', purchaseOrderId: 'o1', expectedRevision: 2, lines: [{ purchaseOrderLineId: 'l1', quantity: '5', net: '600.00' }], commandId: expect.any(String) },
        });
        expect(onDone).toHaveBeenCalledWith('m9');
    });

    const waitingBill = (over: Record<string, unknown> = {}) => ({
        id: 'b7', billNumber: 'INV-707', supplier: { legalName: 'Balkan Paper' }, dueDay: '2026-05-10', currency: 'EUR', pricesShown: true, netMinor: 60000, need: 'MATCH_OR_STATE',
        orders: [{ id: 'o1', label: 'PO-0012', status: 'APPROVED', reasons: ['EXPECTED'] }], orderCount: 1, statement: null,
        can: { compare: true, state: true, confirm: false },
        ...over,
    });
    const onCompare = jest.fn();
    const onWaitingDone = jest.fn();
    const onWaitingStale = jest.fn();
    const openWaiting = (items: unknown[], more = false) =>
        render(<BillsWaiting waiting={{ items, more } as never} failed={false} onCompare={onCompare} onDone={onWaitingDone} onStale={onWaitingStale} />);

    it('shows nothing while no bill waits', () => {
        openWaiting([]);
        expect(byId('erp-bills-waiting')).toBeNull();
    });

    it('lists a bill that waits, with its open orders and only the acts the server offers', () => {
        openWaiting([waitingBill(), waitingBill({ id: 'b8', orderCount: 3, can: { compare: false, state: false, confirm: false } })]);
        const row = screen.getByTestId('erp-bill-waiting-b7');
        expect(row.textContent).toContain('INV-707 · Balkan Paper');
        expect(row.textContent).toContain('Open orders: PO-0012');
        fireEvent.click(within(row).getByText('Compare with an order'));
        expect(onCompare).toHaveBeenCalledWith(expect.objectContaining({ id: 'b7' }));
        const other = screen.getByTestId('erp-bill-waiting-b8');
        expect(other.textContent).toContain('and 2 more');
        expect(within(other).queryAllByRole('button')).toHaveLength(0);
    });

    it('says what a bill is for once, a repeated send keeping its command, and that a second person confirms', async () => {
        openWaiting([waitingBill()]);
        fireEvent.click(screen.getByTestId('erp-bill-waiting-state-b7'));
        await click('erp-bill-statement-submit');
        expect(byId('erp-bill-statement-error')).not.toBeNull();
        choose('erp-bill-statement-reason', 'OTHER');
        expect(screen.getByText(/Somebody else who may approve purchases confirms this/)).toBeTruthy();
        await click('erp-bill-statement-submit');
        expect(byId('erp-bill-statement-error')?.textContent).toBe('Say what the bill is for.');
        typeIn('erp-bill-statement-note', 'A broken shelf');
        fetchMock.mockImplementationOnce(() => Promise.reject(new Error('offline')));
        await click('erp-bill-statement-submit');
        fetchMock.mockImplementationOnce(() => respond(201, { statement: { stands: false }, replayed: false }));
        await click('erp-bill-statement-submit');
        expect(sent(0)).toEqual({
            url: '/api/t/acme/erp/supplier-bills/b7/order-statement', body: { reasonCode: 'OTHER', note: 'A broken shelf', commandId: expect.any(String) },
        });
        expect(sent(1)).toEqual(sent(0));
        expect(onWaitingDone).toHaveBeenCalledWith('Saved. A second person confirms it before the bill is posted.');
    });

    it('confirms what somebody else said, naming the version on screen, and reads again when it moved', async () => {
        openWaiting([waitingBill({ need: 'CONFIRM', statement: { reasonCode: 'OTHER', statedByUserId: 'u-ivan', version: 1, note: 'A broken shelf' }, can: { compare: false, state: false, confirm: true } })]);
        expect(screen.getByTestId('erp-bill-waiting-b7').textContent).toContain('Ivan Kolev said this is not for an order: Another reason.');
        fireEvent.click(screen.getByTestId('erp-bill-waiting-confirm-b7'));
        expect(byId('erp-bill-statement-words')?.textContent).toBe('A broken shelf');
        fetchMock.mockImplementationOnce(() => respond(409, { error: { code: 'CONFLICT', message: 'moved', details: { reason: 'ERP_STALE_VERSION' } } }));
        await click('erp-bill-statement-confirm');
        expect(onWaitingStale).toHaveBeenCalledTimes(1);
        expect(onWaitingDone).not.toHaveBeenCalled();
        fetchMock.mockImplementationOnce(() => respond(200, { stands: true }));
        await click('erp-bill-statement-confirm');
        expect(sent(1)).toEqual({ url: '/api/t/acme/erp/supplier-bills/b7/order-statement/confirm', body: { expectedVersion: 1 } });
        expect(onWaitingDone).toHaveBeenCalledTimes(1);
    });
});
