/**
 * CRM's sales orders (Inflect Business P10.1b), rendered.
 *
 *   The list      reads one API path per status filter and keeps the open
 *                 order in the URL.
 *   The sheet     offers confirming, cancelling and handing to finance only
 *                 as the order's `can` allows, sends each with the version on
 *                 screen, and reads the order again after a stale refusal.
 *   Opening       keeps one create key across a retry of the same input and
 *                 mints another when the input changed; a refusal is said in
 *                 the page's own words.
 *   The quote     shows the revision's order, or offers opening one, as the
 *                 server's `orderOpen` says; and, once finance holds an
 *                 issued invoice for it, whether that is paid, partly paid or
 *                 unpaid, with who sees the amounts.
 *   The policy    changes only once the open orders are reviewed, names the
 *                 version and the count the page showed, and reads the
 *                 settings again when either moved.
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
    usePathname: () => '/t/acme/crm/orders',
    useSearchParams: () => new URLSearchParams(''),
}));

jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme', userId: 'u-ana' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

jest.mock('@/components/ui/user-combobox', () => ({
    useTenantMembers: () => ({ data: [{ id: 'u-bo', name: 'Bo Ivanov', email: 'bo@example.test' }] }),
    UserCombobox: ({ id }: { id: string }) => <span data-testid={id} />,
}));

jest.mock('@/components/ui/combobox', () => ({
    Combobox: ({
        id,
        options,
        selected,
        setSelected,
        buttonProps,
    }: {
        id?: string;
        options: Array<{ value: string; label: string }>;
        selected: { value: string } | null;
        setSelected: (o: { value: string; label: string } | null) => void;
        buttonProps?: { id?: string };
    }) => (
        <select
            data-testid={id ?? buttonProps?.id}
            value={selected?.value ?? '__none'}
            onChange={(e) => setSelected(options.find((o) => o.value === e.target.value) ?? null)}
        >
            <option value="__none">—</option>
            {options.map((o) => (
                <option key={o.value} value={o.value}>
                    {o.label}
                </option>
            ))}
        </select>
    ),
}));

// The quote's lines are tested with the quote screens; here only the order block matters.
jest.mock('@/app/t/[tenantSlug]/(app)/crm/quotes/QuoteLinesTable', () => ({ QuoteLinesTable: () => null }));

const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), message: jest.fn(), dismiss: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToast: () => mockToast,
}));

/** What a read of a path returns (a stored value, else the fallback), every path read, and each re-read. */
const mockSwrStore = new Map<string, unknown>();
const mockSwrPaths: string[] = [];
const mockRereads: string[] = [];
jest.mock('@/lib/hooks/use-tenant-swr', () => {
    const { useReducer } = jest.requireActual('react') as typeof import('react');
    return {
        useTenantSWR: (path: string | null, options?: { fallbackData?: unknown }) => {
            const [, reread] = useReducer((n: number) => n + 1, 0);
            if (path) mockSwrPaths.push(path);
            const found = path && mockSwrStore.has(path) ? mockSwrStore.get(path) : undefined;
            return {
                data: found !== undefined ? found : options?.fallbackData,
                error: undefined,
                isLoading: false,
                isValidating: false,
                mutate: () => {
                    if (path) mockRereads.push(path);
                    reread();
                    return Promise.resolve();
                },
            };
        },
    };
});

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { OrdersClient } from '@/app/t/[tenantSlug]/(app)/crm/orders/OrdersClient';
import { OrderSheet } from '@/app/t/[tenantSlug]/(app)/crm/orders/OrderSheet';
import { OpenOrderModal } from '@/app/t/[tenantSlug]/(app)/crm/orders/OpenOrderModal';
import { orderListPath, type OrderDetailWire, type OrderWire } from '@/app/t/[tenantSlug]/(app)/crm/orders/order-ui';
import { QuoteOfferPanel } from '@/app/t/[tenantSlug]/(app)/crm/quotes/[quoteId]/QuoteOfferPanel';
import { instantOf, nowFields, type QuoteDetailWire } from '@/app/t/[tenantSlug]/(app)/crm/quotes/quote-ui';
import { OrderSettingsClient } from '@/app/t/[tenantSlug]/(app)/admin/crm/order-settings/OrderSettingsClient';

const AT = '2026-12-17T10:00:00.000Z';

function order(over: Partial<OrderWire> = {}): OrderWire {
    return {
        id: 'o-1',
        orderNumber: 1,
        orderReference: 'SO-0001',
        quoteId: 'q-1',
        revisionId: 'r-1',
        dealId: 'd-1',
        accountId: 'a-1',
        dealTitle: 'Office fit-out',
        accountName: 'Acme Ltd',
        quoteReference: 'Q-0001',
        quoteNumber: 1,
        revisionNumber: 2,
        currency: 'EUR',
        netMinor: 100000,
        taxMinor: 20000,
        grossMinor: 120000,
        contentHash: 'h'.repeat(64),
        lineCount: 1,
        status: 'DRAFT',
        statusChangedAt: AT,
        customerReference: 'PO-77',
        shopReference: null,
        confirmedAt: null,
        confirmationChannel: null,
        cancelReasonCode: null,
        version: 1,
        createdByUserId: 'u-bo',
        createdAt: AT,
        updatedAt: AT,
        ...over,
    };
}

function detail(over: Partial<OrderDetailWire> = {}, orderOver: Partial<OrderWire> = {}): OrderDetailWire {
    return {
        order: order(orderOver),
        lines: [{ position: 1, productId: null, lineLabel: 'Desk', unitLabel: 'pcs', quantity: '10', netMinor: 100000, taxMinor: 20000, grossMinor: 120000 }],
        events: [
            {
                id: 'e-1',
                kind: 'CREATED',
                fromStatus: null,
                toStatus: 'DRAFT',
                toVersion: 1,
                channel: null,
                occurredAt: null,
                reasonCode: null,
                note: null,
                movementId: null,
                actorUserId: 'u-bo',
                createdAt: AT,
            },
        ],
        orderPolicy: 'DIRECT',
        intent: null,
        deliveryNotes: [],
        fulfilment: {
            lines: [{ position: 1, unitLabel: 'pcs', ordered: '10', delivered: '0', returned: '0', net: '0' }],
            totals: [{ unitLabel: 'pcs', ordered: '10', delivered: '0', returned: '0', net: '0' }],
            movements: [],
            truncated: false,
        },
        can: { confirm: false, cancel: false, offer: false, checkStock: false, refreshStock: false },
        ...over,
    };
}

function jsonResponse(status: number, body: unknown) {
    return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

const STALE = { error: { code: 'CONFLICT', message: 'Changed meanwhile.', details: { reason: 'CRM_STALE_VERSION' } } };

const originalFetch = global.fetch;
let fetchMock: jest.Mock;
let answers: Array<() => Promise<Response>>;
const sent = () =>
    (fetchMock.mock.calls as Array<[string, RequestInit]>).map(([url, init]) => ({
        url,
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
    }));

beforeEach(() => {
    mockSwrStore.clear();
    mockSwrPaths.length = 0;
    mockRereads.length = 0;
    answers = [];
    fetchMock = jest.fn(async () => {
        const next = answers.shift();
        if (!next) throw new Error('no answer left');
        return next();
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    Object.values(mockToast).forEach((f) => f.mockClear());
    window.history.replaceState(null, '', '/t/acme/crm/orders');
});

afterAll(() => {
    global.fetch = originalFetch;
});

async function flush() {
    await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
    });
}

describe('the order list', () => {
    const FIRST = orderListPath({});

    it('shows the orders read from one path, with the account, the quote and the status', () => {
        render(<OrdersClient initial={{ items: [order(), order({ id: 'o-2', orderNumber: 2, orderReference: 'SO-0002', status: 'CONFIRMED' })], nextCursor: null }} initialPath={FIRST} initialFilters={{}} initialOrderId={null} />);
        const table = screen.getByTestId('crm-orders-table');
        expect(within(table).getAllByText('SO-0001').length).toBeGreaterThan(0);
        expect(within(table).getAllByText('Acme Ltd').length).toBeGreaterThan(0);
        expect(within(table).getAllByText('Q-0001, revision 2').length).toBeGreaterThan(0);
        expect(within(table).getAllByText('Confirmed').length).toBeGreaterThan(0);
        expect(new Set(mockSwrPaths)).toEqual(new Set([FIRST]));
    });

    it('opens an order in the sheet and keeps it in the URL', () => {
        mockSwrStore.set('/crm/orders/o-1', detail());
        render(<OrdersClient initial={{ items: [order()], nextCursor: null }} initialPath={FIRST} initialFilters={{}} initialOrderId={null} />);
        fireEvent.click(within(screen.getByTestId('crm-orders-table')).getAllByText('SO-0001')[0]);
        expect(window.location.search).toBe('?order=o-1');
        expect(document.getElementById('crm-order-sheet-customer-reference')!.textContent).toBe('PO-77');
    });
});

describe('the order sheet', () => {
    function renderSheet(d: OrderDetailWire) {
        mockSwrStore.set(`/crm/orders/${d.order.id}`, d);
        const onChanged = jest.fn();
        render(<OrderSheet orderId={d.order.id} memberName={(id) => (id === 'u-bo' ? 'Bo Ivanov' : null)} onClose={() => undefined} onChanged={onChanged} />);
        return { onChanged };
    }

    it('shows the order and offers nothing the server does not allow', () => {
        renderSheet(detail());
        expect(document.getElementById('crm-order-sheet-status')!.textContent).toBe('Draft');
        expect(document.getElementById('crm-order-sheet-confirmation')!.textContent).toBe('Not confirmed yet');
        expect(document.getElementById('crm-order-finance-state')!.textContent).toBe('Not handed to finance yet.');
        expect(document.getElementById('crm-order-lines')!.textContent).toContain('Desk');
        expect(document.getElementById('crm-order-history')!.textContent).toContain('Opened');
        expect(document.getElementById('crm-order-confirm')).toBeNull();
        expect(document.getElementById('crm-order-cancel')).toBeNull();
        expect(document.getElementById('crm-order-offer')).toBeNull();
    });

    it('records the customer’s confirmation with the version on screen, asking for the channel first', async () => {
        const { onChanged } = renderSheet(detail({ can: { confirm: true, cancel: true, offer: false, checkStock: false, refreshStock: false } }, { version: 3 }));
        fireEvent.click(document.getElementById('crm-order-confirm')!);
        fireEvent.click(document.getElementById('crm-order-confirm-submit')!);
        expect(document.getElementById('crm-order-confirm-error')!.textContent).toBe('Choose how the customer confirmed.');
        expect(sent()).toEqual([]);
        fireEvent.change(screen.getByTestId('crm-order-confirm-channel'), { target: { value: 'EMAIL' } });
        fireEvent.change(document.getElementById('crm-order-confirm-time')!, { target: { value: '09:15' } });
        answers.push(async () => jsonResponse(200, detail({}, { status: 'CONFIRMED', version: 4 })));
        fireEvent.click(document.getElementById('crm-order-confirm-submit')!);
        await flush();
        const [call] = sent();
        expect(call.url).toBe('/api/t/acme/crm/orders/o-1/confirm');
        expect(call.method).toBe('POST');
        expect(call.body).toEqual({
            channel: 'EMAIL',
            confirmedAt: instantOf(nowFields().day, '09:15'),
            expectedVersion: 3,
            commandId: expect.stringMatching(/^crm-order-confirm-/),
        });
        expect(onChanged).toHaveBeenCalled();
        expect(mockRereads).toContain('/crm/orders/o-1');
    });

    it('cancels with a reason, asking for a note when the reason is OTHER', async () => {
        renderSheet(detail({ can: { confirm: true, cancel: true, offer: false, checkStock: false, refreshStock: false } }, { version: 2 }));
        fireEvent.click(document.getElementById('crm-order-cancel')!);
        fireEvent.change(screen.getByTestId('crm-order-cancel-reason'), { target: { value: 'OTHER' } });
        fireEvent.click(document.getElementById('crm-order-cancel-submit')!);
        expect(document.getElementById('crm-order-cancel-error')!.textContent).toBe('Say why in a note.');
        expect(sent()).toEqual([]);
        fireEvent.change(document.getElementById('crm-order-cancel-note')!, { target: { value: 'Wrong account' } });
        answers.push(async () => jsonResponse(200, detail({}, { status: 'CANCELLED', version: 3 })));
        fireEvent.click(document.getElementById('crm-order-cancel-submit')!);
        await flush();
        expect(sent()).toEqual([
            {
                url: '/api/t/acme/crm/orders/o-1/cancel',
                method: 'POST',
                body: { reasonCode: 'OTHER', note: 'Wrong account', expectedVersion: 2, commandId: expect.stringMatching(/^crm-order-cancel-/) },
            },
        ]);
    });

    it('reads the order again after a stale refusal and says so', async () => {
        renderSheet(detail({ can: { confirm: true, cancel: true, offer: false, checkStock: false, refreshStock: false } }));
        fireEvent.click(document.getElementById('crm-order-cancel')!);
        fireEvent.change(screen.getByTestId('crm-order-cancel-reason'), { target: { value: 'DUPLICATE' } });
        answers.push(async () => jsonResponse(409, STALE));
        fireEvent.click(document.getElementById('crm-order-cancel-submit')!);
        await flush();
        expect(document.getElementById('crm-order-cancel-error')!.textContent).toContain('Someone changed the order meanwhile');
        expect(mockRereads).toContain('/crm/orders/o-1');
    });

    it('hands a confirmed order to finance by its id', async () => {
        const { onChanged } = renderSheet(
            detail({ can: { confirm: false, cancel: false, offer: true, checkStock: false, refreshStock: false } }, { status: 'CONFIRMED', confirmedAt: AT, confirmationChannel: 'PHONE', version: 2 }),
        );
        expect(document.getElementById('crm-order-sheet-confirmation')!.textContent).toContain('By phone');
        answers.push(async () => jsonResponse(200, { rows: [{ outcome: 'CREATED', exclusion: null }] }));
        fireEvent.click(document.getElementById('crm-order-offer')!);
        await flush();
        expect(sent()).toEqual([{ url: '/api/t/acme/crm/finance/intents', method: 'POST', body: { orderIds: ['o-1'], documentLocale: 'en' } }]);
        expect(mockToast.success).toHaveBeenCalledWith('Handed to finance.');
        expect(onChanged).toHaveBeenCalled();
    });
});

describe('opening an order', () => {
    function renderOpen() {
        const onDone = jest.fn();
        render(<OpenOrderModal revisionId="r-1" open onClose={() => undefined} onDone={onDone} />);
        return { onDone };
    }

    it('keeps one create key across a retry of the same input, and mints another when it changed', async () => {
        const { onDone } = renderOpen();
        fireEvent.change(document.getElementById('crm-order-open-customer-reference')!, { target: { value: ' PO-77 ' } });
        answers.push(async () => {
            throw new TypeError('network down');
        });
        fireEvent.click(document.getElementById('crm-order-open-submit')!);
        await flush();
        expect(onDone).not.toHaveBeenCalled();
        answers.push(async () => jsonResponse(201, { outcome: 'CREATED', order: detail(), replayed: false, refusal: null }));
        fireEvent.click(document.getElementById('crm-order-open-submit')!);
        await flush();
        const [first, retry] = sent();
        expect(first.body).toEqual({ revisionId: 'r-1', customerReference: 'PO-77', createKey: expect.stringMatching(/^crm-order-open-/) });
        expect(retry.body.createKey).toBe(first.body.createKey);
        expect(onDone).toHaveBeenCalledWith({ orderId: 'o-1', existing: false });

        fireEvent.change(document.getElementById('crm-order-open-note')!, { target: { value: 'Deliver Monday' } });
        answers.push(async () => jsonResponse(200, { outcome: 'EXISTING', order: detail(), replayed: false, refusal: null }));
        fireEvent.click(document.getElementById('crm-order-open-submit')!);
        await flush();
        expect(sent()[2].body.createKey).not.toBe(first.body.createKey);
        expect(onDone).toHaveBeenLastCalledWith({ orderId: 'o-1', existing: true });
    });

    it('says a refusal in the page’s own words', async () => {
        const { onDone } = renderOpen();
        answers.push(async () =>
            jsonResponse(200, { outcome: 'REFUSED', order: null, replayed: false, refusal: { code: 'ACCOUNT_PRIVATE', message: 'server words' } }),
        );
        fireEvent.click(document.getElementById('crm-order-open-submit')!);
        await flush();
        expect(document.getElementById('crm-order-open-error')!.textContent).toBe('The account is private. Make it a team account first.');
        expect(onDone).not.toHaveBeenCalled();
    });
});

function quoteDetail(finance: Partial<QuoteDetailWire['finance']>): QuoteDetailWire {
    return {
        quote: { accountId: 'a-1', accountName: 'Acme Ltd' },
        current: {
            id: 'r-1',
            integrity: 'VERIFIED',
            effectiveStatus: 'ACCEPTED',
            currency: 'EUR',
            buyer: { name: 'Acme Ltd', identifiers: [], contactName: null, billingAddress: null },
            seller: { legalName: 'Seller Ltd', companyNumber: null, vatNumber: null, address: null },
            priceBasis: 'NET',
            validUntil: AT,
            lines: [],
            net: '1000.00',
            taxBreakdown: [],
            gross: '1200.00',
        },
        decision: { approval: { required: false, reasons: [], approvalDiscountPercent: '0' } },
        finance: {
            intent: null,
            invoice: null,
            offer: { allowed: false, refusal: null },
            orderPolicy: 'ORDER_REQUIRED',
            order: null,
            orderOpen: { allowed: false, refusal: null },
            ...finance,
        },
    } as unknown as QuoteDetailWire;
}

describe('the quote’s order block', () => {
    it('offers opening an order when the server allows it', () => {
        const onOpenOrder = jest.fn();
        render(<QuoteOfferPanel detail={quoteDetail({ orderOpen: { allowed: true, refusal: null } })} offering={false} onOffer={() => undefined} onOpenOrder={onOpenOrder} />);
        expect(document.getElementById('crm-quote-order')!.textContent).toContain('only through a confirmed sales order');
        fireEvent.click(document.getElementById('crm-quote-open-order')!);
        expect(onOpenOrder).toHaveBeenCalled();
    });

    it('links the revision’s order with its status instead', () => {
        render(
            <QuoteOfferPanel
                detail={quoteDetail({ order: { id: 'o-1', orderNumber: 1, orderReference: 'SO-0001', status: 'CONFIRMED', version: 2 } })}
                offering={false}
                onOffer={() => undefined}
                onOpenOrder={() => undefined}
            />,
        );
        expect(document.getElementById('crm-quote-open-order')).toBeNull();
        const link = document.getElementById('crm-quote-order-link')!;
        expect(link.textContent).toBe('Order SO-0001');
        expect(link.getAttribute('href')).toBe('/t/acme/crm/orders?order=o-1');
    });

    it('says why an order cannot be opened, in the page’s own words', () => {
        render(<QuoteOfferPanel detail={quoteDetail({ orderOpen: { allowed: false, refusal: 'NOT_YOURS' } })} offering={false} onOffer={() => undefined} onOpenOrder={() => undefined} />);
        expect(document.getElementById('crm-quote-open-order')).toBeNull();
        expect(document.getElementById('crm-quote-order-refusal')!.textContent).toBe('Only someone who works this deal can open its order.');
    });
});

describe('the quote’s issued invoice', () => {
    const intent = { id: 'i-1', revisionId: 'r-1', status: 'LINKED', holdReasonCode: null, version: 4, offeredAt: AT, grossMinor: 120_000, currency: 'EUR' };
    const show = (invoice: unknown, over: Record<string, unknown> = {}) =>
        render(
            <QuoteOfferPanel
                detail={quoteDetail({ intent: { ...intent, ...over }, invoice } as Partial<QuoteDetailWire['finance']>)}
                offering={false}
                onOffer={() => undefined}
                onOpenOrder={() => undefined}
            />,
        );
    const line = () => document.getElementById('crm-quote-invoice');

    it.each([
        ['UNPAID', 'Unpaid'],
        ['PARTIAL', 'Partly paid'],
        ['PAID', 'Paid'],
    ])('says it is %s, as of when, and that finance sees the amounts', (payment, words) => {
        show({ payment, asOf: AT, stale: false, voided: false });
        expect(line()!.textContent).toMatch(new RegExp(`^Invoice${words}As of `));
        expect(line()!.textContent).toContain('Only finance sees the amounts.');
        // The quote's own total is on the card; nothing beside the invoice's state is money.
        expect(line()!.textContent).not.toMatch(/€/);
        expect(line()!.textContent).not.toContain('Out of date');
    });

    it('says an old reading is out of date, and that nothing was read yet, never a zero', () => {
        const { unmount } = show({ payment: 'PARTIAL', asOf: AT, stale: true, voided: false });
        expect(line()!.textContent).toContain('Out of date');
        unmount();
        show({ payment: 'NOT_OBSERVED', asOf: null, stale: false, voided: false });
        expect(line()!.textContent).toContain('No balance observed yet');
    });

    it('says a voided invoice is voided, whatever was paid', () => {
        show({ payment: 'PAID', asOf: AT, stale: false, voided: true });
        expect(line()!.textContent).toBe('InvoiceVoided');
    });

    it('shows none before one is issued, and names every step finance takes', () => {
        const words = { QUEUED: 'In the finance queue', HELD: 'On hold for review', HANDED_OFF: 'Handed over for invoicing', ISSUING: 'Invoice being issued', LINKED: 'Invoice issued', IN_REVIEW: 'Invoice in review' };
        for (const [status, said] of Object.entries(words)) {
            const { unmount } = show(null, { status });
            expect(document.getElementById('crm-quote-finance-intent')!.textContent).toContain(said);
            expect(line()).toBeNull();
            unmount();
        }
    });
});

describe('the order policy settings', () => {
    const INITIAL = { orderPolicy: 'DIRECT' as const, version: 4, updatedAt: AT, openOrders: 2 };

    function renderSettings() {
        render(<OrderSettingsClient initial={INITIAL} ordersHref="/t/acme/crm/orders" />);
    }

    it('saves a change only once the open orders are reviewed, naming the version and the count', async () => {
        renderSettings();
        expect(document.getElementById('crm-order-settings-open-orders')!.textContent).toContain('Orders still open now: 2.');
        expect((document.getElementById('crm-order-settings-reviewed') as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(document.getElementById('crm-order-settings-policy-ORDER_REQUIRED')!);
        fireEvent.click(document.getElementById('crm-order-settings-save')!);
        await flush();
        expect(document.getElementById('crm-order-settings-notice')!.textContent).toBe('Confirm that you reviewed the open orders.');
        expect(sent()).toEqual([]);
        fireEvent.click(document.getElementById('crm-order-settings-reviewed')!);
        answers.push(async () => jsonResponse(200, { ...INITIAL, orderPolicy: 'ORDER_REQUIRED', version: 5 }));
        fireEvent.click(document.getElementById('crm-order-settings-save')!);
        await flush();
        expect(sent()).toEqual([
            { url: '/api/t/acme/admin/crm/order-settings', method: 'PUT', body: { orderPolicy: 'ORDER_REQUIRED', expectedVersion: 4, reviewedOpenOrders: 2 } },
        ]);
        expect(document.getElementById('crm-order-settings-notice')!.textContent).toBe('The order policy is saved.');
    });

    it('reads the settings again when the open orders changed since the review', async () => {
        renderSettings();
        fireEvent.click(document.getElementById('crm-order-settings-policy-ORDER_REQUIRED')!);
        fireEvent.click(document.getElementById('crm-order-settings-reviewed')!);
        answers.push(async () =>
            jsonResponse(409, { error: { code: 'CONFLICT', message: 'Moved.', details: { reason: 'CRM_ORDER_POLICY_REVIEW_STALE' } } }),
        );
        answers.push(async () => jsonResponse(200, { ...INITIAL, openOrders: 3 }));
        fireEvent.click(document.getElementById('crm-order-settings-save')!);
        await flush();
        await flush();
        expect(sent()[1]).toEqual({ url: '/api/t/acme/admin/crm/order-settings', method: 'GET', body: undefined });
        expect(document.getElementById('crm-order-settings-notice')!.textContent).toBe(
            'The open orders changed since you reviewed them. Review them again, then save.',
        );
        expect(document.getElementById('crm-order-settings-open-orders')!.textContent).toContain('Orders still open now: 3.');
        // The choice and the review are dropped: the person decides again on what is shown.
        expect((document.getElementById('crm-order-settings-reviewed') as HTMLButtonElement).disabled).toBe(true);
    });
});
