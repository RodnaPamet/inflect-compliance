/**
 * CRM's sales metric arithmetic (Inflect Business P11.1), pure: money per
 * currency in integer minor units, shares in basis points, medians, the report
 * period and how an issued invoice counts. The figures over real records are
 * proved in `tests/integration/crm-sales-metrics.test.ts`.
 */
import {
    basisPointsOf,
    compareCurrencies,
    CRM_SALES_METRIC_DICTIONARY,
    CRM_SALES_METRIC_IDS,
    daysOf,
    invoiceStandingOf,
    isCrmSalesMetricId,
    medianOf,
    MoneyByCurrency,
    outstandingStateOf,
    resolveMetricPeriod,
} from '@/lib/crm/sales-metrics';

describe('the dictionary', () => {
    it('defines each of the six figures once, under its own id', () => {
        expect(Object.keys(CRM_SALES_METRIC_DICTIONARY).sort()).toStrictEqual([...CRM_SALES_METRIC_IDS].sort());
        for (const id of CRM_SALES_METRIC_IDS) expect(CRM_SALES_METRIC_DICTIONARY[id].id).toBe(id);
        expect(isCrmSalesMetricId('open_value')).toBe(true);
        expect(isCrmSalesMetricId('revenue')).toBe(false);
        expect(isCrmSalesMetricId(undefined)).toBe(false);
    });

    it('never counts won or accepted value as cash: only outstanding invoices carry any, and only what is settled', () => {
        const withCash = CRM_SALES_METRIC_IDS.filter((id) => CRM_SALES_METRIC_DICTIONARY[id].cash !== 'NEVER');
        expect(withCash).toStrictEqual(['outstanding_invoices']);
        expect(CRM_SALES_METRIC_DICTIONARY.outstanding_invoices.cash).toBe('SETTLED_ONLY');
    });

    it('gives the amounts of issued invoices to finance alone, and every other figure’s to whoever reads it', () => {
        expect(CRM_SALES_METRIC_IDS.filter((id) => CRM_SALES_METRIC_DICTIONARY[id].amounts === 'FINANCE_ONLY')).toStrictEqual(['outstanding_invoices']);
    });

    it('groups every money figure per currency and gives a rate or a median its denominator', () => {
        for (const id of CRM_SALES_METRIC_IDS) {
            const d = CRM_SALES_METRIC_DICTIONARY[id];
            if (d.unit === 'MONEY') expect(d.perCurrency).toBe(true);
            if (d.unit === 'RATE' || d.unit === 'DAYS') expect(d.denominator).not.toBeNull();
            if (d.unit === 'MONEY') expect(d.denominator).toBeNull();
            expect(d.exclusions).toContain('PRIVATE_RECORD_OF_ANOTHER');
        }
    });

    it('is frozen', () => {
        expect(Object.isFrozen(CRM_SALES_METRIC_DICTIONARY)).toBe(true);
    });
});

describe('money per currency', () => {
    it('sums in integer minor units, EUR first, never converted', () => {
        const m = new MoneyByCurrency();
        m.add('USD', 1000);
        m.add('EUR', 125_000);
        m.add('BGN', 50);
        m.add('EUR', 820_000, 2);
        expect(m.totals()).toStrictEqual([
            { currency: 'EUR', count: 3, sumMinor: '945000', sum: '9450.00' },
            { currency: 'BGN', count: 1, sumMinor: '50', sum: '0.50' },
            { currency: 'USD', count: 1, sumMinor: '1000', sum: '10.00' },
        ]);
    });

    it('holds a total past what a number carries exactly', () => {
        const m = new MoneyByCurrency();
        for (let i = 0; i < 5000; i += 1) m.add('EUR', 2_000_000_000);
        expect(m.totals()[0].sumMinor).toBe('10000000000000');
    });

    it('orders currencies EUR first, then by code', () => {
        expect(['USD', 'BGN', 'EUR', 'CHF'].sort(compareCurrencies)).toStrictEqual(['EUR', 'BGN', 'CHF', 'USD']);
    });
});

describe('shares and medians', () => {
    it('a share is in basis points, rounded half up, and over nothing is not assessed', () => {
        expect(basisPointsOf(1, 3)).toBe(3333);
        expect(basisPointsOf(2, 3)).toBe(6667);
        expect(basisPointsOf(1, 8)).toBe(1250);
        expect(basisPointsOf(1, 20_000)).toBe(1);
        expect(basisPointsOf(0, 5)).toBe(0);
        expect(basisPointsOf(5, 5)).toBe(10_000);
        expect(basisPointsOf(0, 0)).toBeNull();
    });

    it('a median over nothing is not assessed, never zero', () => {
        expect(medianOf([])).toBeNull();
        expect(medianOf([4])).toBe(4);
        expect(medianOf([9, 1, 5])).toBe(5);
        expect(medianOf([1, 2, 3, 10])).toBe(2.5);
    });

    it('reads days to a tenth', () => {
        expect(daysOf(7 * 86_400_000)).toBe(7);
        expect(daysOf(36 * 3_600_000)).toBe(1.5);
        expect(daysOf(0)).toBe(0);
    });
});

describe('the report period', () => {
    const now = new Date('2026-12-19T10:00:00Z');

    it('defaults to the last 90 days ending today, in the zone', () => {
        const r = resolveMetricPeriod({}, 'Europe/Sofia', now);
        if (!('period' in r)) throw new Error('refused');
        expect(r.period).toMatchObject({ from: '2026-09-21', to: '2026-12-19', timeZone: 'Europe/Sofia' });
        expect(r.period.start.toISOString()).toBe('2026-09-20T21:00:00.000Z');
        expect(r.period.end.toISOString()).toBe('2026-12-19T21:59:59.999Z');
    });

    it('reads today in the zone asked, not the server’s', () => {
        const late = new Date('2026-12-19T23:30:00Z');
        const r = resolveMetricPeriod({}, 'Europe/Sofia', late);
        if (!('period' in r)) throw new Error('refused');
        expect(r.period.to).toBe('2026-12-20');
    });

    it('extends one given day by the default length', () => {
        const from = resolveMetricPeriod({ from: '2026-01-01' }, 'UTC', now);
        const to = resolveMetricPeriod({ to: '2026-03-31' }, 'UTC', now);
        expect('period' in from && from.period.to).toBe('2026-03-31');
        expect('period' in to && to.period.from).toBe('2026-01-01');
    });

    it('takes one day, and refuses a day that is not one, a reversed period and one over 366 days', () => {
        const one = resolveMetricPeriod({ from: '2026-05-05', to: '2026-05-05' }, 'UTC', now);
        expect('period' in one && [one.period.from, one.period.to]).toStrictEqual(['2026-05-05', '2026-05-05']);
        expect(resolveMetricPeriod({ from: '2026-02-30' }, 'UTC', now)).toStrictEqual({ refusal: 'DAY_INVALID' });
        expect(resolveMetricPeriod({ to: 'yesterday' }, 'UTC', now)).toStrictEqual({ refusal: 'DAY_INVALID' });
        expect(resolveMetricPeriod({ from: '2026-05-06', to: '2026-05-05' }, 'UTC', now)).toStrictEqual({ refusal: 'ORDER' });
        expect('period' in resolveMetricPeriod({ from: '2024-01-01', to: '2024-12-31' }, 'UTC', now)).toBe(true);
        expect(resolveMetricPeriod({ from: '2025-01-01', to: '2026-01-02' }, 'UTC', now)).toStrictEqual({ refusal: 'TOO_LONG' });
    });

    it('reads a length as the last that many days, so a saved "last 30 days" stays relative', () => {
        const last30 = resolveMetricPeriod({ days: 30 }, 'UTC', now);
        expect('period' in last30 && [last30.period.from, last30.period.to]).toStrictEqual(['2026-11-20', '2026-12-19']);
        const after = resolveMetricPeriod({ from: '2026-01-01', days: 7 }, 'UTC', now);
        expect('period' in after && after.period.to).toBe('2026-01-07');
        const both = resolveMetricPeriod({ from: '2026-01-01', to: '2026-01-31', days: 7 }, 'UTC', now);
        expect('period' in both && both.period.to).toBe('2026-01-31');
        for (const days of [0, -1, 1.5, 367]) {
            expect(resolveMetricPeriod({ days }, 'UTC', now)).toStrictEqual({ refusal: 'DAYS_INVALID' });
        }
        expect('period' in resolveMetricPeriod({ days: 366 }, 'UTC', now)).toBe(true);
    });
});

describe('an issued invoice in the outstanding figure', () => {
    const payment = (state: 'NOT_OBSERVED' | 'UNPAID' | 'PARTIAL' | 'PAID', stale = false) => ({ state, stale });

    it('counts by its void and payment readings, a void one in neither total', () => {
        expect(invoiceStandingOf({ void: { state: 'VOID' }, payment: payment('PAID') })).toBe('VOID');
        expect(invoiceStandingOf({ void: { state: 'NOT_VOID' }, payment: payment('NOT_OBSERVED') })).toBe('NOT_OBSERVED');
        expect(invoiceStandingOf({ void: { state: 'NOT_VOID' }, payment: payment('UNPAID', true) })).toBe('STALE');
        expect(invoiceStandingOf({ void: { state: 'NOT_VOID' }, payment: payment('PARTIAL') })).toBe('OUTSTANDING');
        expect(invoiceStandingOf({ void: { state: 'NOT_VOID' }, payment: payment('UNPAID') })).toBe('OUTSTANDING');
        expect(invoiceStandingOf({ void: { state: 'NOT_VOID' }, payment: payment('PAID') })).toBe('PAID');
    });

    it('makes the figure unavailable while any invoice has no reading or only a stale one', () => {
        expect(outstandingStateOf(0, 0)).toStrictEqual({ state: 'AVAILABLE' });
        expect(outstandingStateOf(1, 0)).toStrictEqual({ state: 'UNAVAILABLE', reason: 'BALANCE_NOT_OBSERVED' });
        expect(outstandingStateOf(0, 2)).toStrictEqual({ state: 'UNAVAILABLE', reason: 'BALANCE_STALE' });
        expect(outstandingStateOf(1, 2)).toStrictEqual({ state: 'UNAVAILABLE', reason: 'BALANCE_NOT_OBSERVED' });
    });
});
