/**
 * CRM's sales report screen, its pure helpers (Inflect Business P11.2): the
 * URL's query, the one usecase query the figures, their records and their
 * export all read, the saved filters read back through the URL's reader, a
 * custom period checked as the server checks it, and the lists a figure's
 * records are also worked in.
 */
import {
    currenciesOf,
    customPeriodRefusal,
    dealLinkOf,
    exportPath,
    listLinkOf,
    metricOf,
    metricsApiQuery,
    metricsPath,
    namesSavedFilters,
    recordsKindOf,
    recordsPageAfter,
    recordsPath,
    reportQueryOf,
    reportSearch,
    restoredQuery,
    roundDays,
    savedFiltersOf,
    type CrmSalesReportRow,
} from '@/app/t/[tenantSlug]/(app)/crm/reports/report-ui';
import { CRM_METRIC_PERIOD_MAX_DAYS, CRM_SALES_METRIC_IDS, CRM_SALES_METRIC_DICTIONARY } from '@/lib/crm/sales-metrics';

describe('the report query', () => {
    it('reads the last 90 days by default and keeps a known preset', () => {
        expect(reportQueryOf({})).toEqual({ period: 'last90' });
        expect(reportQueryOf({ period: 'last30' })).toEqual({ period: 'last30' });
        expect(reportQueryOf({ period: 'forever' })).toEqual({ period: 'last90' });
    });

    it('reads a custom period only when both days are days', () => {
        expect(reportQueryOf({ from: '2026-01-01', to: '2026-01-31' })).toEqual({ period: 'custom', from: '2026-01-01', to: '2026-01-31' });
        expect(reportQueryOf({ from: '2026-01-01' })).toEqual({ period: 'last90' });
        expect(reportQueryOf({ from: 'yesterday', to: '2026-01-31', period: 'last30' })).toEqual({ period: 'last30' });
    });

    it('drops an owner, pipeline or currency the report does not read', () => {
        expect(reportQueryOf({ owner: 'me', pipeline: 'p1', currency: 'eur' })).toEqual({
            period: 'last90',
            owner: 'me',
            pipeline: 'p1',
            currency: 'EUR',
        });
        expect(reportQueryOf({ owner: 'a b', pipeline: '../x', currency: 'EURO' })).toEqual({ period: 'last90' });
    });

    it('says whether the URL named a filter a person saves', () => {
        expect(namesSavedFilters({})).toBe(false);
        expect(namesSavedFilters({ owner: 'me' })).toBe(true);
        expect(namesSavedFilters({ period: 'last30' })).toBe(true);
    });
});

describe('one query for the figures, their records and their export', () => {
    it('asks the usecase for days when the period is a preset, and both days when custom', () => {
        expect(metricsApiQuery({ period: 'last30', owner: 'none' })).toEqual({ days: 30, ownerUserId: 'none' });
        expect(metricsApiQuery({ period: 'custom', from: '2026-01-01', to: '2026-01-31', currency: 'BGN' })).toEqual({
            from: '2026-01-01',
            to: '2026-01-31',
            currency: 'BGN',
        });
    });

    it('builds the three paths from the same filters', () => {
        const q = { period: 'last365' as const, pipeline: 'p1', owner: 'u1' };
        expect(metricsPath(q)).toBe('/crm/reports/metrics?days=365&ownerUserId=u1&pipelineId=p1');
        expect(recordsPath('open_value', q)).toBe('/crm/reports/metrics/open_value/records?days=365&ownerUserId=u1&pipelineId=p1&limit=50');
        expect(recordsPageAfter('open_value', q, 'c/1')).toBe(
            '/crm/reports/metrics/open_value/records?days=365&ownerUserId=u1&pipelineId=p1&limit=50&cursor=c%2F1',
        );
        expect(exportPath('open_value', q)).toBe('/crm/reports/metrics/open_value/export?days=365&ownerUserId=u1&pipelineId=p1');
    });
});

describe('the page URL', () => {
    it('leaves the default period out and keeps the open figure', () => {
        expect(reportSearch({ period: 'last90' }, null)).toBe('');
        expect(reportSearch({ period: 'last30', owner: 'me' }, 'stage_age')).toBe('?period=last30&owner=me&metric=stage_age');
        expect(reportSearch({ period: 'custom', from: '2026-02-01', to: '2026-02-28' }, null)).toBe('?from=2026-02-01&to=2026-02-28');
    });

    it('reads only a figure the dictionary has', () => {
        expect(metricOf('accepted_value')).toBe('accepted_value');
        expect(metricOf('cash')).toBeNull();
        expect(metricOf(null)).toBeNull();
    });
});

describe('saved filters', () => {
    it('remember the period and the owner, never the pipeline or the currency', () => {
        expect(savedFiltersOf({ period: 'last30', owner: 'me', pipeline: 'p1', currency: 'EUR' })).toEqual({ period: 'last30', owner: 'me' });
        expect(savedFiltersOf({ period: 'custom', from: '2026-01-01', to: '2026-01-31' })).toEqual({
            period: 'custom',
            from: '2026-01-01',
            to: '2026-01-31',
        });
    });

    it('are read back through the URL reader and keep the current pipeline and currency', () => {
        expect(restoredQuery({ period: 'last90', pipeline: 'p2', currency: 'BGN' }, { period: 'last365', owner: 'none' })).toEqual({
            period: 'last365',
            owner: 'none',
            pipeline: 'p2',
            currency: 'BGN',
        });
        expect(restoredQuery({ period: 'last90' }, { period: 'last30', owner: '<script>', pipeline: 'p9' })).toEqual({ period: 'last30' });
        expect(restoredQuery({ period: 'last90' }, 'last30')).toBeNull();
        expect(restoredQuery({ period: 'last90' }, null)).toBeNull();
    });
});

describe('a custom period', () => {
    it('is refused as the server refuses it', () => {
        expect(customPeriodRefusal('2026-01-01', '2026-01-01')).toBeNull();
        expect(customPeriodRefusal('2026-01-02', '2026-01-01')).toBe('ORDER');
        expect(customPeriodRefusal('2026-1-1', '2026-01-01')).toBe('DAY_INVALID');
        expect(customPeriodRefusal('2026-01-01', '2026-12-31')).toBeNull();
        expect(CRM_METRIC_PERIOD_MAX_DAYS).toBe(366);
        expect(customPeriodRefusal('2026-01-01', '2027-01-01')).toBeNull();
        expect(customPeriodRefusal('2026-01-01', '2027-01-02')).toBe('TOO_LONG');
    });
});

describe('where else the records are worked', () => {
    const filters = (over: Partial<{ ownerUserId: string | null; currency: string | null }> = {}) => ({
        filters: { pipelineId: 'p1', pipelineNamed: true, ownerUserId: null, currency: null, ...over },
    });

    it('opens the board for open value and stage age with the same filters', () => {
        expect(listLinkOf('open_value', filters())).toBe('crm/deals?pipeline=p1&outcome=open');
        expect(listLinkOf('stage_age', filters({ ownerUserId: 'u1', currency: 'EUR' }))).toBe(
            'crm/deals?pipeline=p1&outcome=open&owner=u1&currency=EUR',
        );
    });

    it('opens the overdue tasks for the same people', () => {
        expect(listLinkOf('overdue_tasks', filters())).toBe('crm/tasks?when=overdue&who=team');
        expect(listLinkOf('overdue_tasks', filters({ ownerUserId: 'none' }))).toBe('crm/tasks?when=overdue&who=unassigned');
        expect(listLinkOf('overdue_tasks', filters({ ownerUserId: 'u1' }))).toBe('crm/tasks?when=overdue&who=u1');
    });

    it('has no list for the other figures', () => {
        for (const id of ['closed_win_rate', 'accepted_value', 'outstanding_invoices'] as const) {
            expect(listLinkOf(id, filters())).toBeNull();
        }
    });

    it('opens one deal beside the board', () => {
        expect(dealLinkOf('p1', 'd1')).toBe('crm/deals?pipeline=p1&deal=d1');
    });

    it("lists each figure's records as the dictionary says", () => {
        for (const id of CRM_SALES_METRIC_IDS) expect(recordsKindOf(id)).toBe(CRM_SALES_METRIC_DICTIONARY[id].records);
    });
});

describe('days', () => {
    it('keep one decimal at most', () => {
        expect(roundDays(3)).toBe(3);
        expect(roundDays(2.25)).toBe(2.3);
        expect(roundDays(0.04)).toBe(0);
    });
});

describe('the currency filter', () => {
    it('offers a currency only an issued invoice is in, to a reader who is given no amount', () => {
        const none = { totals: [] };
        const report = {
            metrics: {
                open_value: none,
                closed_win_rate: { wonTotals: [], lostTotals: [] },
                accepted_value: { totals: [{ currency: 'EUR', count: 1, sumMinor: '100', sum: '1.00' }] },
                outstanding_invoices: { amounts: 'FINANCE_ONLY', currencies: ['USD'], outstanding: null, settled: null, notObserved: { count: 0, gross: null } },
            },
        } as unknown as CrmSalesReportRow;
        expect(currenciesOf(report)).toEqual(['EUR', 'USD']);
    });
});
