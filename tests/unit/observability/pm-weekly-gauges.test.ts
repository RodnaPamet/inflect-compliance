/**
 * The gauges of the PM module's weekly numbers (Islestone module 9.1): what they report,
 * under which labels, and for how long. They report for one day after the count, so that a
 * week's numbers never stand beside the next week's.
 */
const callbacks = new Map<string, (result: { observe: (value: number, labels?: Record<string, string>) => void }) => void>();

jest.mock('@opentelemetry/api', () => ({
    ...jest.requireActual('@opentelemetry/api'),
    metrics: {
        getMeterProvider() {
            return this;
        },
        getMeter: () => ({
            createObservableGauge: (name: string) => ({
                addCallback: (cb: never) => callbacks.set(name, cb),
            }),
        }),
    },
}));

import { _resetBusinessMetricsForTesting, BUSINESS_METRIC_NAMES, setPmWeeklyNumbers, startPmWeeklyGauges } from '@/lib/observability/business-metrics';

const COUNTED = new Date('2031-03-24T04:45:00.000Z');
const NUMBERS = { itemsCreated: 2, itemsDone: 11, activePeople: 3, proposalsApproved: 3, proposalsRefused: 1, forecasts: 2, forecastsOffDays: 3.5 };

/** What every gauge reports at `now`, as `name{labels} value`. */
function scrape(now: Date): string[] {
    jest.setSystemTime(now);
    const out: string[] = [];
    for (const [name, cb] of callbacks) cb({ observe: (value, labels) => out.push(`${name}${labels ? JSON.stringify(labels) : ''} ${value}`) });
    return out;
}

describe('the weekly gauges of the PM module', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        callbacks.clear();
        _resetBusinessMetricsForTesting();
        startPmWeeklyGauges();
    });
    afterEach(() => jest.useRealTimers());

    it('report nothing before a count', () => {
        expect(callbacks.size).toBe(5);
        for (const name of callbacks.keys()) expect(BUSINESS_METRIC_NAMES).toContain(name);
        expect(scrape(COUNTED)).toEqual([]);
    });

    it('report the last count, by change and by answer, and no workspace', () => {
        setPmWeeklyNumbers(NUMBERS, COUNTED);
        expect(scrape(COUNTED)).toEqual([
            'business.pm.items{"change":"created"} 2',
            'business.pm.items{"change":"done"} 11',
            'business.pm.people.active 3',
            'business.pm.proposals{"answer":"approved"} 3',
            'business.pm.proposals{"answer":"refused"} 1',
            'business.pm.forecasts 2',
            'business.pm.forecasts.off.days 3.5',
        ]);
    });

    it('say nothing of how far forecasts were off when none came due', () => {
        setPmWeeklyNumbers({ ...NUMBERS, forecasts: 0, forecastsOffDays: null }, COUNTED);
        const said = scrape(COUNTED);
        expect(said).toContain('business.pm.forecasts 0');
        expect(said.some((line) => line.startsWith('business.pm.forecasts.off.days'))).toBe(false);
    });

    it('stop a day after the count', () => {
        setPmWeeklyNumbers(NUMBERS, COUNTED);
        expect(scrape(new Date(COUNTED.getTime() + 24 * 3_600_000 - 1))).toHaveLength(7);
        expect(scrape(new Date(COUNTED.getTime() + 24 * 3_600_000))).toEqual([]);
    });
});
