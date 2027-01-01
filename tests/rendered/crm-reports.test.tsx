/**
 * CRM's sales report (Inflect Business P11.2), rendered.
 *
 *   The figures   are the server's report, per currency; won and accepted
 *                 value say they are not money received, and a figure that
 *                 cannot be read says why instead of showing a zero.
 *   Drill-down    a figure's records are read with the SAME query as the
 *                 figures, and its export is that query's CSV.
 *   Filters       a change of period reads the figures again for it, keeps
 *                 it in the URL, and is remembered; opened with no period or
 *                 owner in the URL, the report restores the remembered ones.
 *   Amounts paid  are finance's: a seller reads how many invoices are paid,
 *                 partly paid and unpaid, each record's state, and who sees
 *                 the amounts; finance reads the amounts as before.
 *   Invoices      link to the finance queue only for a finance reviewer.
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
    usePathname: () => '/t/acme/crm/reports',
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

jest.mock('@/components/ui/date-picker/date-range-picker', () => ({
    DateRangePicker: ({ id }: { id?: string }) => <span data-testid={id} />,
}));

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: React.ReactNode }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

/** What a read of a path returns (a stored value, else the fallback), and every path read. */
const mockSwrStore = new Map<string, unknown>();
const mockSwrPaths: string[] = [];
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null, options?: { fallbackData?: unknown }) => {
        if (path) mockSwrPaths.push(path);
        const found = path && mockSwrStore.has(path) ? mockSwrStore.get(path) : undefined;
        return {
            data: found !== undefined ? found : options?.fallbackData,
            error: undefined,
            isLoading: false,
            isValidating: false,
            mutate: () => Promise.resolve(),
        };
    },
}));

import { AssistantPageContextProvider, useAssistantPageContext } from '@/components/assistant/assistant-page-context';
import { ReportsClient } from '@/app/t/[tenantSlug]/(app)/crm/reports/ReportsClient';
import {
    exportPath,
    metricsPath,
    recordsPath,
    type CrmReportQuery,
    type CrmSalesReportRow,
} from '@/app/t/[tenantSlug]/(app)/crm/reports/report-ui';

const AT = '2026-12-19T09:00:00.000Z';
const fresh = { computedAt: AT, sourceLatestAt: AT };
const eur = (sum: string, count: number) => ({ currency: 'EUR', count, sumMinor: sum.replace('.', ''), sum });

function report(over: Partial<CrmSalesReportRow['metrics']> = {}, filters: Partial<CrmSalesReportRow['filters']> = {}): CrmSalesReportRow {
    return {
        dictionaryVersion: 2,
        period: { from: '2026-09-21', to: '2026-12-19', timeZone: 'Europe/Sofia', start: '2026-09-20T21:00:00.000Z', end: '2026-12-19T22:00:00.000Z' },
        filters: { pipelineId: 'p-1', pipelineNamed: false, ownerUserId: null, currency: null, ...filters },
        computedAt: AT,
        metrics: {
            open_value: { state: 'AVAILABLE', count: 3, totals: [eur('9450.00', 3)], freshness: fresh },
            closed_win_rate: {
                state: 'AVAILABLE',
                closed: 3,
                won: 2,
                lost: 1,
                rateBp: 6667,
                wonTotals: [eur('20500.00', 2)],
                lostTotals: [eur('1000.00', 1)],
                byCurrency: [{ currency: 'EUR', won: 2, lost: 1, rateBp: 6667, wonSumMinor: '2050000', wonSum: '20500.00' }],
                reopened: 0,
                corrections: 0,
                freshness: fresh,
            },
            stage_age: {
                state: 'AVAILABLE',
                count: 3,
                medianDays: 4,
                idle: 1,
                stages: [{ stageId: 's-1', name: 'New', count: 3, medianDays: 4, oldestDays: 9, idle: 1 }],
                freshness: fresh,
            },
            overdue_tasks: { state: 'AVAILABLE', overdue: 1, open: 4, shareBp: 2500, freshness: fresh },
            accepted_value: { state: 'AVAILABLE', count: 1, totals: [eur('4800.00', 1)], late: 0, freshness: fresh },
            outstanding_invoices: {
                state: 'UNAVAILABLE',
                reason: 'BALANCE_NOT_OBSERVED',
                issued: 1,
                amounts: 'SHOWN',
                currencies: ['EUR'],
                outstanding: [],
                settled: [],
                unpaid: 0,
                partlyPaid: 0,
                paid: 0,
                voided: 0,
                notObserved: { count: 1, gross: [eur('4800.00', 1)] },
                stale: { count: 0, oldestAsOf: null },
                freshness: fresh,
            },
            ...over,
        },
    };
}

const PIPELINES = [{ id: 'p-1', name: 'Sales', isDefault: true }];
const DEFAULT_QUERY: CrmReportQuery = { period: 'last90' };

function renderReport(props: Partial<React.ComponentProps<typeof ReportsClient>> = {}, within: (page: React.ReactElement) => React.ReactElement = (page) => page) {
    const initialQuery = props.initialQuery ?? DEFAULT_QUERY;
    return render(within(
        <ReportsClient
            initialReport={report()}
            initialQuery={initialQuery}
            initialPath={metricsPath(initialQuery)}
            initialMetric={null}
            restoreSaved={false}
            refused={false}
            pipelines={PIPELINES}
            reviewsFinance={false}
            {...props}
        />,
    ));
}

beforeEach(() => {
    mockSwrStore.clear();
    mockSwrPaths.length = 0;
    window.localStorage.clear();
    window.history.replaceState(null, '', '/t/acme/crm/reports');
});

describe('the figures', () => {
    it("shows the server's figures per currency and says won and accepted value are not cash", () => {
        renderReport();
        const open = document.getElementById('crm-report-open_value')!;
        expect(within(open).getByText('€9,450')).toBeTruthy();
        expect(within(open).getByText('Not money received.')).toBeTruthy();
        const won = document.getElementById('crm-report-closed_win_rate')!;
        expect(within(won).getByText('€20,500')).toBeTruthy();
        expect(within(won).getByText('Not money received.')).toBeTruthy();
        const accepted = document.getElementById('crm-report-accepted_value')!;
        expect(within(accepted).getByText('€4,800')).toBeTruthy();
        expect(within(accepted).getByText('Not money received.')).toBeTruthy();
    });

    it('says why a figure cannot be read instead of showing a zero', () => {
        renderReport();
        const invoices = document.getElementById('crm-report-outstanding_invoices')!;
        expect(invoices.textContent).not.toMatch(/€0(?![\d,])/);
        expect(invoices.textContent).toContain('no balance reading yet');
    });

    it('shows no win rate when nothing closed', () => {
        renderReport({
            initialReport: report({
                closed_win_rate: {
                    state: 'NOT_ASSESSED',
                    closed: 0,
                    won: 0,
                    lost: 0,
                    rateBp: null,
                    wonTotals: [],
                    lostTotals: [],
                    byCurrency: [],
                    reopened: 0,
                    corrections: 0,
                    freshness: { computedAt: AT, sourceLatestAt: null },
                },
            }),
        });
        const won = document.getElementById('crm-report-closed_win_rate')!;
        expect(within(won).getByText('No deal closed in this period')).toBeTruthy();
        expect(won.textContent).not.toContain('%');
    });
});

describe('the drill-down', () => {
    it("reads a figure's records and its export with the figures' own query", () => {
        renderReport({ initialQuery: { period: 'last30', owner: 'u-bo' }, initialReport: report({}, { ownerUserId: 'u-bo' }) });
        fireEvent.click(document.getElementById('crm-report-open_value-records')!);
        const q: CrmReportQuery = { period: 'last30', owner: 'u-bo' };
        expect(mockSwrPaths).toContain(recordsPath('open_value', q));
        expect(document.getElementById('crm-report-records-export')!.getAttribute('href')).toBe(`/api/t/acme${exportPath('open_value', q)}`);
        expect(document.getElementById('crm-report-records-list')!.getAttribute('href')).toBe(
            '/t/acme/crm/deals?pipeline=p-1&outcome=open&owner=u-bo',
        );
        expect(window.location.search).toBe('?period=last30&owner=u-bo&metric=open_value');
    });

    it('closes again from its own button', () => {
        renderReport({ initialMetric: 'overdue_tasks' });
        expect(document.getElementById('crm-report-records')).toBeTruthy();
        fireEvent.click(document.getElementById('crm-report-records-close')!);
        expect(document.getElementById('crm-report-records')).toBeNull();
    });

    it('links an invoice to the finance queue only for a finance reviewer', () => {
        const q: CrmReportQuery = DEFAULT_QUERY;
        const page = {
            kind: 'INVOICES',
            items: [
                {
                    intentId: 'i-1',
                    quoteNumber: 7,
                    quoteReference: 'Q-0007',
                    revisionNumber: 1,
                    currency: 'EUR',
                    grossMinor: 480000,
                    gross: '4800.00',
                    standing: 'NOT_OBSERVED',
                    payment: 'NOT_OBSERVED',
                    unpaidMinor: null,
                    settledMinor: null,
                    readingAsOf: null,
                    dealId: null,
                },
            ],
            nextCursor: null,
        };
        mockSwrStore.set(recordsPath('outstanding_invoices', q), page);
        const { unmount } = renderReport({ initialMetric: 'outstanding_invoices', reviewsFinance: true });
        const table = document.getElementById('crm-report-records-table')!;
        expect(within(table).getByRole('link', { name: /Q-0007/ }).getAttribute('href')).toBe('/t/acme/crm/finance?intent=i-1');
        unmount();
        renderReport({ initialMetric: 'outstanding_invoices', reviewsFinance: false });
        const again = document.getElementById('crm-report-records-table')!;
        expect(within(again).queryByRole('link', { name: /Q-0007/ })).toBeNull();
        expect(within(again).getByText(/Q-0007/)).toBeTruthy();
    });
});

describe('what a customer paid', () => {
    const byPayment = (over: Partial<CrmSalesReportRow['metrics']['outstanding_invoices']> = {}) =>
        report({
            outstanding_invoices: {
                state: 'AVAILABLE', issued: 6, amounts: 'FINANCE_ONLY', currencies: ['EUR'], outstanding: null, settled: null, unpaid: 1, partlyPaid: 2, paid: 3, voided: 0,
                notObserved: { count: 0, gross: null }, stale: { count: 0, oldestAsOf: null }, freshness: fresh, ...over,
            },
        });
    const card = () => document.getElementById('crm-report-outstanding_invoices')!;

    it('is counted by state for a seller, with who sees the amounts and no money', () => {
        renderReport({ initialReport: byPayment() });
        const states = within(card()).getByLabelText('Issued invoices by payment');
        for (const [label, count] of [['Paid', '3'], ['Partly paid', '2'], ['Unpaid', '1'], ['Not read yet', '0'], ['Reading out of date', '0'], ['Voided', '0']]) {
            expect(within(states).getByText(label).parentElement!.textContent).toBe(`${label}${count}`);
        }
        expect(document.getElementById('crm-report-outstanding-withheld')!.textContent).toBe('Only finance sees the amounts.');
        expect(card().textContent).not.toMatch(/€|Still owed|Received|Nothing/);
    });

    it('says why when there is too much to read, and never counts zero of it', () => {
        renderReport({ initialReport: byPayment({ state: 'UNAVAILABLE', reason: 'TOO_MANY_RECORDS', unpaid: 0, partlyPaid: 0, paid: 0 }) });
        expect(card().textContent).toContain('too many records');
        expect(document.getElementById('crm-report-outstanding-by-payment')).toBeNull();
    });

    it('is each invoice’s state in a seller’s records, a void and an old reading said, with no amount column', () => {
        const row = (intentId: string, standing: string, payment: string) => ({
            intentId, quoteNumber: 7, quoteReference: `Q-${intentId}`, revisionNumber: 1, currency: 'EUR', grossMinor: 480000, gross: '4800.00',
            standing, payment, unpaidMinor: null, settledMinor: null, readingAsOf: AT, dealId: null,
        });
        mockSwrStore.set(recordsPath('outstanding_invoices', DEFAULT_QUERY), {
            kind: 'INVOICES', amounts: 'FINANCE_ONLY', nextCursor: null,
            items: [row('part', 'OUTSTANDING', 'PARTIAL'), row('none', 'OUTSTANDING', 'UNPAID'), row('all', 'PAID', 'PAID'), row('old', 'STALE', 'PARTIAL'), row('void', 'VOID', 'PAID'), row('unread', 'NOT_OBSERVED', 'NOT_OBSERVED')],
        });
        renderReport({ initialMetric: 'outstanding_invoices', initialReport: byPayment() });
        const table = document.getElementById('crm-report-records-table')!;
        const said = (reference: string) => {
            const cells = within(table).getByText(new RegExp(`Q-${reference}\\b`)).closest('tr, li, [role="row"], [data-mobile-card]')!;
            return cells.textContent!;
        };
        expect(said('part')).toContain('Partly paid');
        expect(said('none')).toContain('Unpaid');
        expect(said('all')).toContain('Paid');
        expect(said('old')).toMatch(/Partly paid.*Reading out of date/);
        expect(said('void')).toContain('Voided');
        expect(said('void')).not.toContain('Paid');
        expect(said('unread')).toContain('Not read yet');
        for (const header of ['Unpaid', 'Received']) expect(within(table).queryByRole('columnheader', { name: header })).toBeNull();
        expect(document.getElementById('crm-report-records-withheld')!.textContent).toBe('Only finance sees the amounts.');
    });

    it('keeps finance’s amounts and columns', () => {
        renderReport({
            reviewsFinance: true,
            initialMetric: 'outstanding_invoices',
            initialReport: byPayment({ amounts: 'SHOWN', outstanding: [eur('1800.00', 1)], settled: [eur('3000.00', 1)], notObserved: { count: 0, gross: [] } }),
        });
        expect(within(card()).getByText('€1,800')).toBeTruthy();
        expect(within(card()).getByText('€3,000')).toBeTruthy();
        expect(document.getElementById('crm-report-outstanding-withheld')).toBeNull();
        expect(document.getElementById('crm-report-records-withheld')).toBeNull();
    });
});

describe('the filters', () => {
    it('read the figures again for a new period, keep it in the URL and remember it', () => {
        renderReport();
        act(() => {
            fireEvent.change(screen.getByTestId('crm-report-period'), { target: { value: 'last30' } });
        });
        expect(mockSwrPaths).toContain(metricsPath({ period: 'last30' }));
        expect(window.location.search).toBe('?period=last30');
        expect(JSON.parse(window.localStorage.getItem('crm-report:acme') ?? 'null')).toEqual({ period: 'last30' });
    });

    it('restore the remembered period and owner when the URL names neither', () => {
        window.localStorage.setItem('crm-report:acme', JSON.stringify({ period: 'last365', owner: 'none' }));
        renderReport({ restoreSaved: true });
        expect(mockSwrPaths).toContain(metricsPath({ period: 'last365', owner: 'none' }));
        expect(window.location.search).toBe('?period=last365&owner=none');
    });

    it('are what the assistant is told, in the words its tools take, the saved ones and the open figure too', () => {
        const Told = () => <output>{JSON.stringify(useAssistantPageContext().filters)}</output>;
        const told = () => JSON.parse(screen.getByRole('status').textContent!) as unknown;
        window.localStorage.setItem('crm-report:acme', JSON.stringify({ period: 'last30', owner: 'none' }));
        renderReport({ restoreSaved: true }, (page) => (
            <AssistantPageContextProvider>
                {page}
                <Told />
            </AssistantPageContextProvider>
        ));
        expect(told()).toEqual({ days: '30', ownerUserId: 'none' });
        fireEvent.change(screen.getByTestId('crm-report-period'), { target: { value: 'last365' } });
        expect(told()).toEqual({ days: '365', ownerUserId: 'none' });
    });

    it('leave a period the URL named alone', () => {
        window.localStorage.setItem('crm-report:acme', JSON.stringify({ period: 'last365' }));
        renderReport({ restoreSaved: false, initialQuery: { period: 'last30' } });
        expect(mockSwrPaths).not.toContain(metricsPath({ period: 'last365' }));
    });
});
