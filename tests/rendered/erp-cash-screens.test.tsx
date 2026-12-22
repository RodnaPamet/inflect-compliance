/**
 * The cash screens of ERP (Inflect Business P21), rendered over one book with
 * two boxes, a voucher and a count.
 *
 *   1. The forecast keeps what is there, what is set aside and what is
 *      expected apart, one currency at a time, flags the days the balance goes
 *      below zero, says when it is not whole, and shows salaries as one total
 *      when the server withholds them.
 *   2. A step is offered only where the server offers it, and the page says
 *      why when it does not.
 *   3. A box, a voucher and a count send exactly the body the route takes. A
 *      lost answer is sent again under the same command; another input is
 *      another command.
 *   4. A refusal is said in words: a box that would run short, a count the
 *      books moved under, a record somebody changed meanwhile.
 *   5. Both languages hold every sentence these screens use.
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
    usePathname: () => '/t/acme/erp/cash',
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
        useCurrentUserId: () => 'u-ivo',
    };
});

const mockSwrStore = new Map<string, unknown>();
const mockSwrErrors = new Set<string>();
const mockSwrPaths: string[] = [];
const mockMutate = jest.fn();
const mockListeners = new Set<() => void>();
jest.mock('@/lib/hooks/use-tenant-swr', () => {
    const react = jest.requireActual('react') as typeof React;
    return {
        useTenantSWR: (path: string | null, options?: { fallbackData?: unknown }) => {
            const [, redraw] = react.useReducer((n: number) => n + 1, 0);
            react.useEffect(() => {
                mockListeners.add(redraw);
                return () => void mockListeners.delete(redraw);
            }, []);
            const mutate = react.useCallback(
                (next?: unknown) => {
                    mockMutate(path, next);
                    if (path && next !== undefined) {
                        mockSwrStore.set(path, next);
                        mockListeners.forEach((l) => l());
                    }
                    return Promise.resolve();
                },
                [path],
            );
            if (path) mockSwrPaths.push(path);
            return {
                data: path && mockSwrStore.has(path) ? mockSwrStore.get(path) : options?.fallbackData,
                error: path && mockSwrErrors.has(path) ? new Error('refused') : undefined,
                isLoading: false,
                isValidating: false,
                mutate,
            };
        },
    };
});

jest.mock('@/components/ui/user-combobox', () => {
    const members = { data: [{ id: 'u-ana', name: 'Ana Petrova', email: 'ana@example.test' }, { id: 'u-ivo', name: 'Ivo Dimitrov', email: 'ivo@example.test' }, { id: 'u-mia', name: 'Mia Georgieva', email: 'mia@example.test' }] };
    return {
        useTenantMembers: () => members,
        UserCombobox: ({ id, selectedId, onChange }: { id: string; selectedId: string | null; onChange: (id: string | null) => void }) => (
            <select data-testid={id} value={selectedId ?? '__none'} onChange={(e) => onChange(e.target.value === '__none' ? null : e.target.value)}>
                <option value="__none">—</option>
                {members.data.map((m) => (
                    <option key={m.id} value={m.id}>
                        {m.name}
                    </option>
                ))}
            </select>
        ),
    };
});

const mockApiGet = jest.fn();
jest.mock('@/lib/api-client', () => ({ ...jest.requireActual('@/lib/api-client'), apiGet: (url: string) => mockApiGet(url) }));

jest.mock('@/components/ui/combobox', () => ({
    Combobox: ({
        id,
        options,
        selected,
        setSelected,
    }: {
        id: string;
        options: Array<{ value: string; label: string }> | undefined;
        selected: { value: string } | null;
        setSelected: (o: { value: string; label: string } | null) => void;
    }) => (
        <select data-testid={id} value={selected?.value ?? '__none'} onChange={(e) => setSelected((options ?? []).find((o) => o.value === e.target.value) ?? null)}>
            <option value="__none">—</option>
            {(options ?? []).map((o) => (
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

import fs from 'node:fs';
import path from 'node:path';
import { CashForecastClient } from '@/app/t/[tenantSlug]/(app)/erp/cash/CashForecastClient';
import { CashBoxesClient } from '@/app/t/[tenantSlug]/(app)/erp/cash/boxes/CashBoxesClient';
import { CashVouchersClient } from '@/app/t/[tenantSlug]/(app)/erp/cash/vouchers/CashVouchersClient';
import { CashCountsClient } from '@/app/t/[tenantSlug]/(app)/erp/cash/counts/CashCountsClient';
import {
    cashAccountsPath,
    cashBoxPath,
    cashBoxesPath,
    cashCountPath,
    cashCountsPath,
    cashForecastPath,
    cashVoucherPath,
    cashVouchersPath,
    type CashBoxWire,
    type CashCountRow,
    type CashForecastWire,
    type CashLedgerAccount,
    type CashVoucherWire,
} from '@/lib/erp/cash-ui';
import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

const BOOK = { id: 'b1', code: 'MAIN', entityLabel: 'Acme Ltd', today: '2026-03-10', canPrepare: true };
const READER = { ...BOOK, canPrepare: false };

const account = (id: string, code: string, label: string, over: Partial<CashLedgerAccount> = {}): CashLedgerAccount => ({
    id, code, label, nature: 'DEBIT', currency: null, restricted: false, requiredDimensions: [], effectiveFrom: '2026-01-01', effectiveTo: null, ...over,
});
const ACCOUNTS = [
    account('a-501', '501', 'Cash office'),
    account('a-502', '502', 'Cash shop'),
    account('a-601', '601', 'Materials'),
    account('a-503', '503', 'Cash dollars', { currency: 'USD' }),
    account('a-701', '701', 'Sales', { nature: 'CREDIT' }),
];

function box(over: Partial<CashBoxWire> = {}): CashBoxWire {
    return {
        id: 'x1', bookId: 'b1', label: 'Office', currency: 'EUR', ledgerAccountId: 'a-501', ledgerAccountCode: '501', ledgerAccountLabel: 'Cash office', custodianUserId: 'u-ana',
        status: 'ACTIVE', balance: '250.00', vouchersWaiting: 1, openCountId: null, closedAt: null, closedByUserId: null, version: 3, createdAt: '2026-01-05T08:00:00.000Z',
        can: { changeCustodian: true, close: false, recordVoucher: true, count: true }, ...over,
    } as CashBoxWire;
}
const SHOP = box({
    id: 'x2', label: 'Shop', ledgerAccountId: 'a-502', ledgerAccountCode: '502', ledgerAccountLabel: 'Cash shop', custodianUserId: 'u-ivo', balance: '0.00', vouchersWaiting: 0,
    can: { changeCustodian: true, close: true, recordVoucher: true, count: false },
});

function voucher(over: Partial<CashVoucherWire> = {}): CashVoucherWire {
    return {
        id: 'v1', bookId: 'b1', number: 12, cashBoxId: 'x1', cashBoxLabel: 'Office', kind: 'PAYMENT', amount: '300.00', currency: 'EUR', day: '2026-03-10', counterAccountId: 'a-601',
        counterAccountCode: '601', counterAccountLabel: 'Materials', memo: 'Paper', documentRef: null, fiscalReceipt: { typedReference: null }, status: 'PROPOSED', rejectCode: null,
        createdByUserId: 'u-ana', createdAt: '2026-03-10T08:00:00.000Z', decidedByUserId: null, decidedAt: null, journalId: null, version: 1, can: { decide: true },
        drawer: { heldOnDay: '250.00', afterwards: '-50.00', short: true }, ...over,
    } as unknown as CashVoucherWire;
}
function count(over: Partial<CashCountRow> = {}): CashCountRow {
    return {
        id: 'c1', bookId: 'b1', cashBoxId: 'x1', cashBoxLabel: 'Office', day: '2026-03-10', currency: 'EUR', denominations: [{ value: '50.00', pieces: 4 }, { value: '20.00', pieces: 1 }],
        counted: '220.00', expected: '250.00', variance: '-30.00', hasVariance: true, note: null, status: 'COUNTED', varianceCode: null, varianceAccountCode: null, countedByUserId: 'u-ana',
        createdAt: '2026-03-10T17:00:00.000Z', reviewedByUserId: null, reviewedAt: null, journalId: null, version: 1, viewerKeptIt: false, can: { review: true }, ...over,
    } as unknown as CashCountRow;
}

const NONE = { in: '0.00', out: '0.00' };
function forecast(over: Partial<CashForecastWire> = {}): CashForecastWire {
    const day = (d: string, running: string, more: Record<string, string> = {}) => ({ day: d, reservedOut: '0.00', forecastIn: '0.00', forecastOut: '0.00', running, ...more });
    return {
        bookId: 'b1', asOf: '2026-03-10', throughDay: '2026-04-08', days: 30, complete: true, gaps: [],
        currencies: [
            {
                currency: 'USD', actual: '40.00', reserved: '0.00', available: '40.00', days: [day('2026-03-10', '40.00'), day('2026-03-11', '40.00')], lowest: { day: '2026-03-10', running: '40.00' },
                overdue: NONE, disputed: NONE, unusedCredit: NONE, beyond: { ...NONE, reservedOut: '0.00' },
            },
            {
                currency: 'EUR', actual: '1250.00', reserved: '400.00', available: '850.00',
                days: [
                    day('2026-03-10', '850.00', { reservedOut: '400.00' }),
                    day('2026-03-11', '850.00'),
                    day('2026-03-12', '-50.00', { forecastOut: '900.00' }),
                    day('2026-03-13', '-50.00'),
                    day('2026-03-14', '150.00', { forecastIn: '200.00' }),
                ],
                lowest: { day: '2026-03-12', running: '-50.00' },
                overdue: { in: '70.00', out: '0.00' }, disputed: { in: '0.00', out: '33.00' }, unusedCredit: { in: '11.00', out: '0.00' }, beyond: { ...NONE, reservedOut: '0.00' },
            },
        ],
        holdings: [
            { id: 'ba1', kind: 'BANK_ACCOUNT', label: 'Main account', currency: 'EUR', open: true, actual: '1000.00', reserved: '400.00', available: '600.00', statement: { day: '2026-03-09', closing: '1010.00' } },
            { id: 'ba2', kind: 'BANK_ACCOUNT', label: 'Dollar account', currency: 'USD', open: true, actual: '40.00', reserved: '0.00', available: '40.00', statement: null },
            { id: 'x1', kind: 'CASH_BOX', label: 'Office', currency: 'EUR', open: true, actual: '250.00', reserved: '0.00', available: '250.00', statement: null },
        ],
        obligations: [{ id: 'o1', kind: 'TAX', label: 'VAT February', currency: 'EUR', amount: '120.00', day: '2026-03-14' }],
        salaries: { withheld: true, totals: [{ currency: 'EUR', amount: '780.00', placedOn: '2026-03-12' }] },
        ...over,
    } as unknown as CashForecastWire;
}

function respond(status: number, body: unknown) {
    return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)) } as Response);
}
const refuse = (status: number, reason: string, message: string, details: Record<string, unknown> = {}) => respond(status, { error: { message, details: { reason, ...details } } });

let fetchMock: jest.Mock;
beforeEach(() => {
    mockSwrStore.clear();
    mockSwrErrors.clear();
    mockSwrPaths.length = 0;
    mockMutate.mockClear();
    mockApiGet.mockReset();
    mockSwrStore.set(cashAccountsPath('b1'), { items: ACCOUNTS, truncated: false });
    window.history.replaceState(null, '', '/t/acme/erp/cash');
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
});

function sentBody(call = 0): Record<string, unknown> {
    return JSON.parse(String((fetchMock.mock.calls[call][1] as RequestInit).body)) as Record<string, unknown>;
}
const sentTo = (call = 0) => String(fetchMock.mock.calls[call][0]);
const byId = (id: string) => document.getElementById(id) as HTMLElement;
async function click(id: string) {
    await act(async () => {
        fireEvent.click(byId(id));
    });
}
function type(id: string, value: string) {
    fireEvent.change(byId(id), { target: { value } });
}
function choose(id: string, value: string) {
    fireEvent.change(screen.getByTestId(id), { target: { value } });
}
const optionsOf = (id: string) => [...(screen.getByTestId(id) as HTMLSelectElement).options].map((o) => o.value).filter((v) => v !== '__none');

describe('the forecast', () => {
    const query = { bookId: 'b1', asOf: null, days: 30 };
    const show = (view: CashForecastWire) =>
        render(<CashForecastClient books={[BOOK]} initialQuery={query} initial={view} initialPath={cashForecastPath('b1', query)} />);

    it('keeps what is there, set aside and free apart, euro first and nothing converted', () => {
        show(forecast());
        const cards = [...document.querySelectorAll('[id^="erp-cash-forecast-"]')].map((e) => e.id).filter((id) => /-(EUR|USD)$/.test(id));
        expect(cards).toEqual(['erp-cash-forecast-EUR', 'erp-cash-forecast-USD']);
        expect(screen.getByTestId('erp-cash-actual-EUR').textContent).toContain('€1,250.00');
        expect(screen.getByTestId('erp-cash-reserved-EUR').textContent).toContain('€400.00');
        expect(screen.getByTestId('erp-cash-available-EUR').textContent).toContain('€850.00');
        expect(screen.getByTestId('erp-cash-actual-USD').textContent).toContain('$40.00');
        expect(screen.getByTestId('erp-cash-actual-EUR').textContent).not.toMatch(/what was not read/i);
        // Nothing is created here, so nothing is a primary action.
        expect(byId('erp-cash-forecast-incomplete')).toBeNull();
    });

    it('sets the bank closing balance beside the books, and says when there is none', () => {
        show(forecast());
        const eur = screen.getByTestId('erp-cash-holdings-EUR-table');
        expect(eur.textContent).toContain('€1,000.00');
        expect(eur.textContent).toContain('€1,010.00');
        expect(eur.textContent).not.toContain('Dollar account');
        expect(within(eur).getByText('Office').closest('a')?.getAttribute('href')).toBe('/t/acme/erp/cash/boxes?cashBox=x1');
        expect(screen.getByTestId('erp-cash-holdings-USD-table').textContent).toContain('No statement yet');
    });

    it('flags the day the balance goes below zero and leaves out only days without movement', async () => {
        show(forecast());
        expect(byId('erp-cash-below-zero-EUR').textContent).toContain('expected to run out');
        expect(byId('erp-cash-below-zero-USD')).toBeNull();
        const days = screen.getByTestId('erp-cash-days-EUR-table');
        const rows = () => within(days).getAllByRole('row').length - 1;
        expect(rows()).toBe(3);
        expect(within(days).getAllByText('Below zero')).toHaveLength(1);
        await click('erp-cash-every-day-EUR');
        expect(rows()).toBe(5);
        expect(within(days).getAllByText('Below zero')).toHaveLength(2);
    });

    it('sets overdue, disputed and unused credit apart, each with what the days do with it', () => {
        show(forecast());
        expect(screen.getByTestId('erp-cash-overdue-EUR').textContent).toMatch(/€70\.00 due to you.*Counted on the first day/);
        expect(screen.getByTestId('erp-cash-disputed-EUR').textContent).toMatch(/€33\.00 to pay.*Not counted in any day/);
        expect(screen.getByTestId('erp-cash-unusedCredit-EUR').textContent).toContain('€11.00 owed back to customers');
        expect(screen.queryByTestId('erp-cash-beyond-EUR')).toBeNull();
        expect(byId('erp-cash-apart-USD')).toBeNull();
    });

    it('shows salaries as one total when their details are withheld', () => {
        show(forecast());
        const list = byId('erp-cash-obligations-EUR');
        expect(list.textContent).toContain('VAT February');
        expect(within(list).getAllByRole('listitem')).toHaveLength(2);
        expect(screen.getByTestId('erp-cash-salaries-EUR').textContent).toMatch(/€780\.00.*need their own access/);
    });

    it('never shows a balance as whole when something was not read', () => {
        show(forecast({ complete: false, gaps: ['PAYABLES_TRUNCATED'] }));
        expect(byId('erp-cash-forecast-incomplete').textContent).toContain('Not every unpaid supplier bill was read.');
        for (const figure of ['actual', 'reserved', 'available', 'lowest']) {
            for (const currency of ['EUR', 'USD']) expect(screen.getByTestId(`erp-cash-${figure}-${currency}`).textContent).toContain('Something was not read.');
        }
        expect(screen.getByTestId('erp-cash-days-EUR-table').textContent).toContain('Expected balance (incomplete)');
        expect(screen.getByTestId('erp-cash-holdings-EUR-table').textContent).toContain('Free to use (incomplete)');
    });

    it('keeps the starting day and the horizon in the address and reads the same path', () => {
        show(forecast());
        choose('erp-cash-forecast-days', '60');
        choose('erp-cash-forecast-as-of', '2026-03-01');
        expect(window.location.search).toBe('?book=b1&asOf=2026-03-01&days=60');
        expect(mockSwrPaths).toContain(cashForecastPath('b1', { asOf: '2026-03-01', days: 60 }));
        // A day to come is not a starting day.
        choose('erp-cash-forecast-as-of', '2026-05-01');
        expect(window.location.search).toBe('?book=b1&days=60');
    });

    it('says a failed read, not an empty one', () => {
        mockSwrErrors.add(cashForecastPath('b1', query));
        render(<CashForecastClient books={[BOOK]} initialQuery={query} initial={null} initialPath={null} />);
        expect(byId('erp-cash-forecast-error')).not.toBeNull();
        expect(screen.queryByText('Nothing to forecast yet')).toBeNull();
    });
});

describe('cash boxes', () => {
    const show = (over: Partial<React.ComponentProps<typeof CashBoxesClient>> = {}) =>
        render(
            <CashBoxesClient books={[BOOK]} initialBookId="b1" initial={{ items: [box(), SHOP] }} initialPath={cashBoxesPath('b1', false)} serverFilters={{}} initialCashBoxId={null} {...over} />,
        );

    it('list what each holds and who keeps it, and add only where the server takes one', () => {
        const { unmount } = show();
        const table = screen.getByTestId('erp-cash-boxes-table');
        expect(table.textContent).toContain('€250.00');
        expect(table.textContent).toContain('Ana Petrova');
        expect(table.textContent).toContain('Vouchers waiting: 1');
        expect(byId('erp-cash-box-new').textContent).toBe('Cash box');
        unmount();
        show({ books: [READER] });
        expect(byId('erp-cash-box-new')).toBeNull();
    });

    it('offer only accounts the server takes, never one another box uses, and send the box', async () => {
        show();
        await click('erp-cash-box-new');
        expect(optionsOf('erp-cash-box-account')).toEqual(['a-601']);
        await click('erp-cash-box-save');
        expect(byId('erp-cash-box-error').textContent).toContain('Give the cash box a name.');
        expect(fetchMock).not.toHaveBeenCalled();
        type('erp-cash-box-label', 'Travel');
        choose('erp-cash-box-account', 'a-601');
        choose('erp-cash-box-custodian', 'u-ana');
        fetchMock.mockReturnValueOnce(refuse(409, 'ERP_CASH_BOX_CURRENCY', 'server words', { currency: 'BGN' }));
        await click('erp-cash-box-save');
        expect(sentTo()).toBe('/api/t/acme/erp/books/b1/cash-boxes');
        expect(sentBody()).toEqual({ boxLabel: 'Travel', currency: 'EUR', ledgerAccountId: 'a-601', custodianUserId: 'u-ana' });
        expect(byId('erp-cash-box-error').textContent).toContain('This book is kept in BGN.');
        fetchMock.mockReturnValueOnce(respond(201, box({ id: 'x3', label: 'Travel' })));
        await click('erp-cash-box-save');
        expect(window.location.search).toBe('?cashBox=x3');
    });

    it('say what stands in the way of closing, and lead to the vouchers and counts', () => {
        mockSwrStore.set(cashBoxPath('x1'), box({ openCountId: 'c1', can: { changeCustodian: false, close: false, recordVoucher: true, count: false } }));
        show({ initialCashBoxId: 'x1' });
        expect(byId('erp-cash-box-close')).toBeNull();
        expect(byId('erp-cash-box-change-custodian')).toBeNull();
        expect(byId('erp-cash-box-not-closed').querySelectorAll('li')).toHaveLength(3);
        expect(byId('erp-cash-box-vouchers').getAttribute('href')).toBe('/t/acme/erp/cash/vouchers?book=b1&box=x1');
        expect(byId('erp-cash-box-counts').getAttribute('href')).toBe('/t/acme/erp/cash/counts?book=b1&box=x1&count=c1');
    });

    it('never say there is money in a box whose balance is below zero', () => {
        mockSwrStore.set(cashBoxPath('x1'), box({ balance: '-20.00', vouchersWaiting: 0, can: { changeCustodian: false, close: false, recordVoucher: true, count: true } }));
        show({ initialCashBoxId: 'x1' });
        expect(byId('erp-cash-box-not-closed').querySelector('li')?.textContent).toBe('Its balance in the books is not zero.');
    });

    it('open under their own name while one is still read', () => {
        show({ initialCashBoxId: 'x9' });
        expect(screen.getByRole('dialog').textContent).toMatch(/^Cash box/);
    });

    it('close an empty box by its version, and read it again when it changed meanwhile', async () => {
        mockSwrStore.set(cashBoxPath('x2'), SHOP);
        show({ initialCashBoxId: 'x2' });
        await click('erp-cash-box-close');
        fetchMock.mockReturnValueOnce(refuse(409, 'ERP_STALE_VERSION', 'server words'));
        await click('erp-cash-box-step-confirm');
        expect(sentTo()).toBe('/api/t/acme/erp/cash-boxes/x2/close');
        expect(sentBody()).toEqual({ expectedVersion: 3 });
        expect(byId('erp-cash-box-notice').textContent).toContain('Somebody changed this');
        expect(byId('erp-cash-box-step-confirm')).toBeNull();
        expect(mockMutate).toHaveBeenCalledWith(cashBoxPath('x2'), undefined);
        // Nothing was sent again by itself.
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('hand a box to somebody else only', async () => {
        mockSwrStore.set(cashBoxPath('x1'), box());
        show({ initialCashBoxId: 'x1' });
        // It holds money, so closing it is not offered beside this step.
        expect(byId('erp-cash-box-close')).toBeNull();
        await click('erp-cash-box-change-custodian');
        choose('erp-cash-box-new-custodian', 'u-ana');
        await click('erp-cash-box-step-confirm');
        expect(byId('erp-cash-box-step-error').textContent).toContain('somebody other than');
        // Nor does a person take a box over themselves.
        choose('erp-cash-box-new-custodian', 'u-ivo');
        await click('erp-cash-box-step-confirm');
        expect(byId('erp-cash-box-step-error').textContent).toContain('Choose somebody else');
        expect(fetchMock).not.toHaveBeenCalled();
        choose('erp-cash-box-new-custodian', 'u-mia');
        fetchMock.mockReturnValueOnce(respond(200, { cashBox: box({ custodianUserId: 'u-mia', version: 4 }), replayed: false }));
        await click('erp-cash-box-step-confirm');
        expect(sentBody()).toEqual({ expectedVersion: 3, custodianUserId: 'u-mia' });
        expect(byId('erp-cash-box').textContent).toContain('Mia Georgieva');
    });
});

describe('cash vouchers', () => {
    const list = cashVouchersPath('b1', {});
    const show = (over: Partial<React.ComponentProps<typeof CashVouchersClient>> = {}) =>
        render(
            <CashVouchersClient
                books={[BOOK]}
                initialBookId="b1"
                initialBoxes={[box(), SHOP]}
                initial={{ items: [voucher()], nextCursor: null }}
                initialPath={list}
                serverFilters={{}}
                initialVoucherId={null}
                {...over}
            />,
        );

    it('open under their own name while one is still read', () => {
        show({ initialVoucherId: 'v9' });
        expect(screen.getByRole('dialog').textContent).toMatch(/^Cash voucher/);
    });

    it('are prepared only by whom the server lets, and only over a box in use', () => {
        const { unmount } = show();
        expect(byId('erp-cash-voucher-new').textContent).toBe('Voucher');
        expect(screen.getByTestId('erp-cash-vouchers-table').textContent).toContain('€300.00');
        unmount();
        const other = show({ books: [READER] });
        expect(byId('erp-cash-voucher-new')).toBeNull();
        other.unmount();
        show({ initialBoxes: [] });
        expect(byId('erp-cash-voucher-new')).toBeNull();
    });

    it('go out under one command for one input, and under another once it changes', async () => {
        show();
        await click('erp-cash-voucher-new');
        choose('erp-cash-voucher-box', 'x1');
        // The other side is never a drawer: money between two boxes goes through a transit account.
        expect(optionsOf('erp-cash-voucher-account')).toEqual(['a-601', 'a-701']);
        type('erp-cash-voucher-amount', '12,50');
        choose('erp-cash-voucher-account', 'a-601');
        type('erp-cash-voucher-memo', 'Paper');
        fetchMock.mockReturnValueOnce(Promise.reject(new Error('gone')));
        await click('erp-cash-voucher-save');
        expect(byId('erp-cash-voucher-error').textContent).toContain('never recorded twice');
        fetchMock.mockReturnValueOnce(Promise.reject(new Error('gone')));
        await click('erp-cash-voucher-save');
        type('erp-cash-voucher-amount', '13,50');
        fetchMock.mockReturnValueOnce(respond(201, { voucher: voucher({ id: 'v9' }), replayed: false }));
        await click('erp-cash-voucher-save');
        const { commandId, ...body } = sentBody(0);
        expect(sentTo()).toBe('/api/t/acme/erp/books/b1/cash-vouchers');
        expect(body).toEqual({ cashBoxId: 'x1', kind: 'PAYMENT', amount: '12.50', day: '2026-03-10', counterAccountId: 'a-601', memo: 'Paper' });
        expect(sentBody(1).commandId).toBe(commandId);
        expect(sentBody(2).commandId).not.toBe(commandId);
        expect(window.location.search).toBe('?voucher=v9');
    });

    it('are never offered to the person who prepared them', () => {
        mockSwrStore.set(cashVoucherPath('v1'), voucher({ createdByUserId: 'u-ivo', can: { decide: false }, drawer: null }));
        show({ initialVoucherId: 'v1' });
        expect(byId('erp-cash-voucher-approve')).toBeNull();
        expect(byId('erp-cash-voucher-waiting').textContent).toContain('You prepared this voucher');
    });

    it('say in words when the box does not hold enough, and stay open', async () => {
        mockSwrStore.set(cashVoucherPath('v1'), voucher());
        show({ initialVoucherId: 'v1' });
        expect(byId('erp-cash-voucher-drawer').textContent).toMatch(/holds €250\.00.*cannot be approved/);
        await click('erp-cash-voucher-approve');
        fetchMock.mockReturnValueOnce(refuse(409, 'ERP_CASH_BOX_SHORT', 'server words', { held: '250.00', day: '2026-03-10' }));
        await click('erp-cash-voucher-decision-confirm');
        expect(sentTo()).toBe('/api/t/acme/erp/cash-vouchers/v1/decide');
        expect(sentBody()).toEqual({ expectedVersion: 1, decision: 'APPROVE' });
        expect(byId('erp-cash-voucher-decision-error').textContent).toContain('holds only €250.00');
    });

    it('are rejected with a reason, and a mistake is put right by the opposite voucher', async () => {
        mockSwrStore.set(cashVoucherPath('v1'), voucher());
        const { unmount } = show({ initialVoucherId: 'v1' });
        await click('erp-cash-voucher-reject');
        await click('erp-cash-voucher-decision-confirm');
        expect(fetchMock).not.toHaveBeenCalled();
        choose('erp-cash-voucher-reject-code', 'NEEDS_EVIDENCE');
        fetchMock.mockReturnValueOnce(
            respond(200, {
                voucher: voucher({ status: 'REJECTED', rejectCode: 'NEEDS_EVIDENCE', decidedByUserId: 'u-ivo', decidedAt: '2026-03-10T09:00:00.000Z', can: { decide: false }, version: 2 }),
                replayed: false,
            }),
        );
        await click('erp-cash-voucher-decision-confirm');
        expect(sentBody()).toEqual({ expectedVersion: 1, decision: 'REJECT', rejectCode: 'NEEDS_EVIDENCE' });
        expect(byId('erp-cash-voucher').textContent).toMatch(/Rejected by Ivo Dimitrov on .*: A document is missing/);
        expect(byId('erp-cash-voucher-drawer')).toBeNull();
        unmount();
        mockSwrStore.set(cashVoucherPath('v1'), voucher({ status: 'APPROVED', decidedByUserId: 'u-ivo', decidedAt: '2026-03-10T09:00:00.000Z', journalId: 'j1', drawer: null, can: { decide: false } }));
        show({ initialVoucherId: 'v1' });
        expect(byId('erp-cash-voucher-opposite').textContent).toContain('record the opposite voucher');
        expect(screen.getByText('Open the journal').getAttribute('href')).toBe('/t/acme/erp/journals/j1');
    });

    it('are read again when somebody decided them meanwhile', async () => {
        mockSwrStore.set(cashVoucherPath('v1'), voucher());
        show({ initialVoucherId: 'v1' });
        await click('erp-cash-voucher-approve');
        fetchMock.mockReturnValueOnce(refuse(409, 'ERP_CASH_VOUCHER_DECIDED', 'server words'));
        await click('erp-cash-voucher-decision-confirm');
        expect(byId('erp-cash-voucher-notice').textContent).toContain('Somebody changed this');
        expect(mockMutate).toHaveBeenCalledWith(cashVoucherPath('v1'), undefined);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
});

describe('cash counts', () => {
    const show = (over: Partial<React.ComponentProps<typeof CashCountsClient>> = {}) =>
        render(
            <CashCountsClient
                books={[BOOK]}
                initialBookId="b1"
                initialBoxes={[box(), SHOP]}
                initial={{ items: [count()], nextCursor: null }}
                initialPath={cashCountsPath('b1', {})}
                serverFilters={{}}
                initialCountId={null}
                {...over}
            />,
        );

    it('are never offered to the person who keeps the box, and the page says so', () => {
        const { unmount } = show({ initialBoxes: [SHOP] });
        expect(byId('erp-cash-count-new')).toBeNull();
        expect(byId('erp-cash-counts-none-offered').textContent).toContain('You cannot count a box you keep');
        unmount();
        show({ books: [READER], initialBoxes: [SHOP] });
        expect(byId('erp-cash-counts-none-offered')).toBeNull();
    });

    it('are taken by notes and coins, with the total worked out and the books not shown', async () => {
        show();
        await click('erp-cash-count-new');
        // The one box left to this person is chosen already; the one they keep is not offered.
        expect(optionsOf('erp-cash-count-box')).toEqual(['x1']);
        expect(byId('erp-cash-count-lines').querySelectorAll('li')).toHaveLength(15);
        await click('erp-cash-count-save');
        expect(byId('erp-cash-count-error').textContent).toContain('say that the box is empty');
        type('erp-cash-count-pieces-3', '4');
        type('erp-cash-count-pieces-10', '3');
        expect(byId('erp-cash-count-total').textContent).toBe('€200.60');
        fetchMock.mockReturnValueOnce(Promise.reject(new Error('gone')));
        await click('erp-cash-count-save');
        fetchMock.mockReturnValueOnce(respond(201, { count: count({ id: 'c9' }), replayed: true }));
        await click('erp-cash-count-save');
        const { commandId, ...body } = sentBody(0);
        expect(body).toEqual({ cashBoxId: 'x1', countDay: '2026-03-10', denominations: [{ value: '50.00', pieces: 4 }, { value: '0.20', pieces: 3 }] });
        expect(sentBody(1).commandId).toBe(commandId);
        expect(window.location.search).toBe('?count=c9');
    });

    it('show the books, the count and the difference, and book a difference with a reason and an account', async () => {
        mockSwrStore.set(cashCountPath('c1'), count());
        show({ initialCountId: 'c1' });
        expect(screen.getByTestId('erp-cash-count-expected').textContent).toContain('€250.00');
        expect(screen.getByTestId('erp-cash-count-counted').textContent).toContain('€220.00');
        expect(screen.getByTestId('erp-cash-count-variance').textContent).toMatch(/30\.00.*Money is missing/);
        expect(byId('erp-cash-count-accept').textContent).toBe('Accept the difference');
        await click('erp-cash-count-accept');
        await click('erp-cash-count-review-confirm');
        expect(fetchMock).not.toHaveBeenCalled();
        choose('erp-cash-count-code', 'WRONG_CHANGE');
        expect(optionsOf('erp-cash-count-account')).toEqual(['a-601', 'a-701']);
        choose('erp-cash-count-account', 'a-601');
        fetchMock.mockReturnValueOnce(refuse(409, 'ERP_CASH_COUNT_MOVED', 'server words', { expected: '250.00', now: '240.00' }));
        await click('erp-cash-count-review-confirm');
        expect(sentTo()).toBe('/api/t/acme/erp/cash-counts/c1/review');
        expect(sentBody()).toEqual({ expectedVersion: 1, decision: 'ACCEPT', varianceCode: 'WRONG_CHANGE', varianceAccountId: 'a-601' });
        expect(byId('erp-cash-count-review-error').textContent).toMatch(/€250\.00 then and say €240\.00 now\. Ask for another count/);
    });

    it('accept an exact count without a reason, and ask for another count', async () => {
        const exact = count({ counted: '250.00', variance: '0.00', hasVariance: false, countedByUserId: 'u-ivo' });
        mockSwrStore.set(cashCountPath('c1'), exact);
        show({ initialCountId: 'c1' });
        await click('erp-cash-count-accept');
        expect(screen.queryByTestId('erp-cash-count-code')).toBeNull();
        fetchMock.mockReturnValueOnce(respond(200, { count: { ...exact, status: 'ACCEPTED', reviewedByUserId: 'u-ivo', reviewedAt: '2026-03-10T18:00:00.000Z', can: { review: false } }, replayed: false }));
        await click('erp-cash-count-review-confirm');
        expect(sentBody()).toEqual({ expectedVersion: 1, decision: 'ACCEPT' });
        expect(byId('erp-cash-count').textContent).toContain('Accepted by Ivo Dimitrov');
        expect(byId('erp-cash-count-actions')).toBeNull();
    });

    it('send a recount with no reason', async () => {
        mockSwrStore.set(cashCountPath('c1'), count());
        show({ initialCountId: 'c1' });
        await click('erp-cash-count-recount');
        fetchMock.mockReturnValueOnce(refuse(409, 'ERP_STALE_VERSION', 'server words'));
        await click('erp-cash-count-review-confirm');
        expect(sentBody()).toEqual({ expectedVersion: 1, decision: 'RECOUNT' });
        expect(byId('erp-cash-count-notice').textContent).toContain('Somebody changed this');
    });

    it.each([
        ['who keeps the box', { countedByUserId: 'u-ana' }, { custodianUserId: 'u-ivo' }, 'You keep this box'],
        ['who kept the box when it was counted', { countedByUserId: 'u-ana', viewerKeptIt: true }, {}, 'You kept this box'],
        ['who counted a difference', { countedByUserId: 'u-ivo' }, {}, 'You counted a difference'],
        ['who approves nothing', { countedByUserId: 'u-ana' }, {}, 'Waiting for a person who approves payments'],
    ])('say why a review is not offered to somebody %s', (_who, counted, kept, words) => {
        mockSwrStore.set(cashCountPath('c1'), count({ ...counted, can: { review: false } } as Partial<CashCountRow>));
        show({ initialCountId: 'c1', initialBoxes: [box(kept)] });
        expect(byId('erp-cash-count-accept')).toBeNull();
        expect(byId('erp-cash-count-waiting').textContent).toContain(words);
    });
});

describe('the copy', () => {
    type Tree = { [key: string]: string | Tree };
    const leaves = (tree: Tree, at = ''): Array<[string, string]> => Object.entries(tree).flatMap(([k, v]) => (typeof v === 'string' ? [[`${at}${k}`, v] as [string, string]] : leaves(v, `${at}${k}.`)));
    const cashOf = (m: unknown) => leaves((m as { modules: { erp: { cash: Tree } } }).modules.erp.cash);

    it('is the same set of sentences, with the same values, in both languages', () => {
        const values = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
        const shape = (rows: Array<[string, string]>) => rows.map(([key, text]) => [key, ...values(text)]);
        expect(shape(cashOf(bg))).toEqual(shape(cashOf(en)));
        expect(cashOf(en).filter(([, text]) => text.includes('—'))).toEqual([]);
    });

    it('holds every sentence the screens name', () => {
        const root = path.resolve(__dirname, '../../src/app/t/[tenantSlug]/(app)/erp/cash');
        const sources = ['.', 'boxes', 'vouchers', 'counts'].flatMap((d) =>
            fs.readdirSync(path.join(root, d)).filter((f) => /\.tsx?$/.test(f)).map((f) => fs.readFileSync(path.join(root, d, f), 'utf8')),
        );
        const known = new Set(cashOf(en).map(([key]) => key));
        const named = sources.flatMap((s) => [...s.matchAll(/'erp\.cash\.([\w.]+)'/g)].map((m) => m[1]));
        expect(named.length).toBeGreaterThan(150);
        expect([...new Set(named)].filter((key) => !known.has(key))).toEqual([]);
    });
});
