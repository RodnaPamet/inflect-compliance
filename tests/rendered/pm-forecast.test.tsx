/**
 * A forecast in the PM module's pages (Islestone module A23c; Islestone's
 * `tests/rendered/forecast.test.tsx`, sub-phase 3.6c, same licensor; its owner
 * decisions 318 to 325), over the real read (only `fetch` and the charts' size
 * are stand-ins):
 *
 *   - a scope page's Forecast section: the three likely dates (never one, never
 *     "confidence"), the chance by the due date, the basis, the assumption and
 *     the caution, with no axe violations; one line of it on a page that needs
 *     the height;
 *   - "Details": the history, share and basis a person may change (each change
 *     a new read), the distribution and the "Chance finished by" curve each
 *     with its table, the seed and the scope's own record;
 *   - a refusal's sentence with its counts and no date; a due date that has
 *     passed; a date past two years; a read over its bound;
 *   - the list's Forecast action, for the current filters without their order,
 *     naming the filters a forecast sets aside;
 *   - the section in Bulgarian.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => {
    const mock = jest.requireActual('../../__mocks__/next-intl.js') as {
        createTranslator: (input: { locale: string; messages: unknown; namespace: string }) => (key: string, params?: Record<string, unknown>) => string;
    } & Record<string, unknown>;
    const messages = { en: jest.requireActual('../../messages/en.json'), bg: jest.requireActual('../../messages/bg.json') } as Record<string, unknown>;
    const held = new Map<string, unknown>();
    return {
        ...mock,
        useTranslations: (namespace: string) => {
            const key = `${mockLocale}:${namespace}`;
            if (!held.has(key)) held.set(key, mock.createTranslator({ locale: mockLocale, messages: messages[mockLocale], namespace }));
            return held.get(key);
        },
    };
});
jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), prefetch: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn() }),
    usePathname: () => '/t/acme/pm/projects/WEB',
    useSearchParams: () => new URLSearchParams(),
    useParams: () => ({ tenantSlug: 'acme' }),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme', userId: 'u-ana' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));
// jsdom lays nothing out: every chart is given a size.
jest.mock('@visx/responsive', () => ({
    ...jest.requireActual('@visx/responsive'),
    ParentSize: ({ children }: { children: (size: { width: number; height: number }) => React.ReactNode }) => children({ width: 640, height: 220 }),
}));

import { ForecastAction, ForecastSection } from '@/components/pm/analytics/forecast';
import { chancePercent } from '@/lib/pm/analytics/chance';
import { dueBucketOf } from '@/components/pm/analytics/forecast/ForecastHistogram';
import { forecastPath } from '@/components/pm/analytics/forecast/use-forecast';
import type { ForecastResponse } from '@/lib/pm/analytics/types';

import { installFetch, renderTimeline } from '../helpers/pm-timeline-harness';

const website = { id: 'p1', name: 'Website', keyPrefix: 'WEB' };
const mobile = { id: 'p2', name: 'Mobile', keyPrefix: 'MOB' };
const dated: ForecastResponse = {
    asOf: '2026-11-27',
    timeZone: 'Europe/Sofia',
    calendarTeamId: null,
    setAside: [],
    scope: { kind: 'project', dueDate: '2026-12-18' },
    remaining: 30,
    basedOn: { kind: 'projects', projects: [website, mobile], team: null },
    offered: { projects: [website, mobile], team: { id: 't1', name: 'Core' } },
    history: { weeks: 12, from: '2026-09-04', to: '2026-11-26', completions: 42, workingDays: 60 },
    share: 100,
    trials: 10_000,
    seed: 123456789,
    refused: null,
    cautions: ['FEW_COMPLETIONS'],
    likely: { p50: { date: '2026-12-10', beyond: false }, p85: { date: '2026-12-17', beyond: false }, p95: { date: '2026-12-22', beyond: false } },
    due: { date: '2026-12-18', finished: 8_734, passed: false },
    histogram: {
        resolution: 'day',
        buckets: [
            { start: '2026-12-09', end: '2026-12-09', trials: 4_000 },
            { start: '2026-12-21', end: '2026-12-21', trials: 6_000 },
        ],
        beyond: 0,
    },
    curve: [
        { date: '2026-12-09', finished: 4_000 },
        { date: '2026-12-21', finished: 10_000 },
    ],
    record: { status: 'SHOWN', size: 30, p50: { scorable: 34, held: 18 }, p85: { scorable: 34, held: 29 }, p95: { scorable: 33, held: 32 } },
};
const ROUTE = 'GET /analytics/forecast';
const reads = (calls: ReturnType<typeof installFetch>['calls']) => calls.filter((c) => c.path === '/analytics/forecast').map((c) => c.search.toString());
const answer = (body: ForecastResponse) => installFetch({ [ROUTE]: { body } });

beforeEach(() => {
    mockLocale = 'en';
});

describe('the Forecast section', () => {
    it('shows the three likely dates, the chance by the due date, the basis, the assumption and the caution, with no axe violations', async () => {
        const { calls } = answer(dated);
        const { container } = renderTimeline(<ForecastSection filters={{ projectId: 'p1' }} />);
        const section = await screen.findByRole('region', { name: 'Forecast' });
        expect(await within(section).findByTestId('pm-forecast-p50')).toHaveTextContent('10 Dec 2026');
        expect(within(section).getByTestId('pm-forecast-p85')).toHaveTextContent('17 Dec 2026');
        expect(within(section).getByTestId('pm-forecast-p95')).toHaveTextContent('22 Dec 2026');
        expect(within(section).getByText('85% likely')).toBeInTheDocument();
        expect(within(section).queryByText(/confidence/i)).toBeNull();
        expect(within(section).getByTestId('pm-forecast-due')).toHaveTextContent('87% chance of finishing by the due date, 18 Dec 2026.');
        expect(within(section).getByText('30 open items. Based on Website, Mobile: 42 items finished in the last 12 weeks.')).toBeInTheDocument();
        expect(within(section).getByText('Assumes these items get all of that throughput and no new items are added.')).toBeInTheDocument();
        expect(within(section).getByRole('note')).toHaveTextContent('Based on few items; the range is wide.');
        // The server's defaults are its own: the page asks for the scope, and without what a summary does not show.
        expect(reads(calls)).toEqual(['projectId=p1&record=0']);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('opens the details: the distribution and the curve with their tables, the marks, the seed and the record', async () => {
        const { calls } = answer(dated);
        renderTimeline(<ForecastSection filters={{ projectId: 'p1' }} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Details' }));
        const sheet = await screen.findByTestId('pm-forecast-detail');
        // How earlier forecasts held is the costly part, and is read with the details alone.
        expect(reads(calls)).toEqual(['projectId=p1&record=0', 'projectId=p1']);
        const histogram = await within(sheet).findByRole('region', { name: 'Distribution' });
        expect(within(histogram).getByRole('table', { name: 'Trials finishing per working day' })).toBeInTheDocument();
        expect(within(histogram).getByRole('rowheader', { name: '21 Dec 2026' })).toBeInTheDocument();
        expect(within(histogram).getAllByRole('listitem').map((b) => b.getAttribute('aria-label'))).toEqual(['09 Dec 2026: 4000 trials (40%)', '21 Dec 2026: 6000 trials (60%)']);
        expect(within(histogram).getByTestId('pm-forecast-histogram-due')).toHaveTextContent('Due 18 Dec');
        const curve = within(sheet).getByRole('region', { name: 'Chance finished by' });
        expect(within(curve).getAllByRole('cell').map((c) => c.textContent)).toEqual(['40%', '100%']);
        expect(within(curve).getAllByTestId('pm-forecast-curve-mark')).toHaveLength(3);
        expect(within(curve).getByTestId('pm-forecast-curve-due')).toHaveTextContent('Due 18 Dec');
        expect(within(sheet).getByTestId('pm-forecast-seed')).toHaveTextContent('10,000 trials; seed 123456789.');
        expect(within(sheet).getByTestId('pm-forecast-record')).toHaveTextContent('Of 34 earlier forecasts here, the 85% date held 29 times (50%: 18 of 34; 95%: 32 of 33).');
        expect(await axe(sheet)).toHaveNoViolations();
    });

    it('reads again for each choice, and keeps the choices together', async () => {
        const { calls } = answer(dated);
        renderTimeline(<ForecastSection filters={{ projectId: 'p1' }} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Details' }));
        const pick = async (name: string) => fireEvent.click(await within(await screen.findByTestId('pm-forecast-controls')).findByRole('radio', { name }));
        await pick('50%');
        await pick('26 weeks');
        await pick('Core (team)');
        await waitFor(() => expect(reads(calls)).toHaveLength(5));
        expect(reads(calls)).toEqual(['projectId=p1&record=0', 'projectId=p1', 'projectId=p1&share=50', 'projectId=p1&historyWeeks=26&share=50', 'projectId=p1&historyWeeks=26&share=50&basedOn=team']);
    });

    it("gives a refusal as its sentence with the counts, and no date", async () => {
        answer({ ...dated, refused: { reason: 'TOO_FEW_COMPLETIONS', completions: 12, needed: 20, weeks: 12 }, likely: null, due: null, histogram: null, curve: null, cautions: [], record: { status: 'NONE' } });
        renderTimeline(<ForecastSection filters={{ projectId: 'p1' }} />);
        expect(await screen.findByTestId('pm-forecast-refused')).toHaveTextContent('Not enough history to forecast: 12 items finished in the last 12 weeks; a forecast needs at least 20.');
        expect(screen.queryByTestId('pm-forecast-dates')).toBeNull();
        expect(screen.queryByText(/Assumes/)).toBeNull();
    });

    it('says a later-than date past two years, and a due date that has passed', async () => {
        answer({ ...dated, likely: { ...dated.likely!, p95: { date: '2028-11-27', beyond: true } }, due: { date: '2026-11-20', finished: null, passed: true } });
        renderTimeline(<ForecastSection filters={{ projectId: 'p1' }} />);
        expect(await screen.findByTestId('pm-forecast-p95')).toHaveTextContent('Later than 27 Nov 2028');
        expect(screen.getByTestId('pm-forecast-due')).toHaveTextContent('The due date, 20 Nov 2026, is today or has passed.');
    });

    it('keeps to one line where the page needs the height, the rest in the sheet', async () => {
        answer(dated);
        const { container } = renderTimeline(<ForecastSection filters={{ projectId: 'p1', milestoneId: 'm1' }} compact />);
        const section = await screen.findByRole('region', { name: 'Forecast' });
        expect(await within(section).findByTestId('pm-forecast-p85')).toHaveTextContent('17 Dec 2026');
        expect(within(section).getByTestId('pm-forecast-due')).toHaveTextContent('87% chance of finishing by the due date, 18 Dec 2026.');
        expect(within(section).queryByText(/Based on/)).toBeNull();
        fireEvent.click(within(section).getByRole('button', { name: 'Details' }));
        expect(await within(await screen.findByTestId('pm-forecast-detail')).findByText(/Based on Website, Mobile/)).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('is written in Bulgarian for a Bulgarian reader', async () => {
        mockLocale = 'bg';
        answer(dated);
        renderTimeline(<ForecastSection filters={{ projectId: 'p1' }} />);
        const section = await screen.findByRole('region', { name: 'Прогноза' });
        expect(await within(section).findByText('85% вероятност')).toBeInTheDocument();
        expect(within(section).getByText('30 отворени елемента. По данни от Website, Mobile: 42 завършени елемента през последните 12 седмици.')).toBeInTheDocument();
        expect(within(section).getByRole('note')).toHaveTextContent('Прогнозата стъпва на малко елементи, затова диапазонът е широк.');
    });
});

describe("the list's Forecast action", () => {
    it('reads nothing until it is opened, then forecasts the current filters without their order, and names the filters set aside', async () => {
        const { calls } = answer({ ...dated, scope: { kind: 'filter', dueDate: null }, due: null, setAside: ['stateCategory', 'due'] });
        renderTimeline(<ForecastAction filters={{ labelId: 'bug', order: 'manual' }} />);
        expect(reads(calls)).toEqual([]);
        fireEvent.click(screen.getByRole('button', { name: 'Forecast' }));
        expect(await screen.findByText('Set aside (a forecast counts open items whatever their status): Category, Due.')).toBeInTheDocument();
        expect(reads(calls)).toEqual(['labelId=bug']);
    });

    it('names a forecast over its bound', async () => {
        installFetch({
            [ROUTE]: { status: 422, body: { error: { code: 'ANALYTICS_TOO_LARGE', message: 'Too many', details: { reason: 'ANALYTICS_TOO_LARGE', what: 'completions', count: 50_001, limit: 50_000 } } } },
        });
        renderTimeline(<ForecastAction filters={{}} />);
        fireEvent.click(screen.getByRole('button', { name: 'Forecast' }));
        expect(await screen.findByTestId('pm-forecast-too-large')).toHaveTextContent('more than 50,000 completed items');
    });
});

describe('what the figures read', () => {
    it('a chance reads 0 or 100 only when none or all of the trials finished', () => {
        expect([0, 1, 8_734, 9_999, 10_000].map((n) => chancePercent(n, 10_000))).toEqual([0, 1, 87, 99, 100]);
    });

    it('equal choices are one read, whatever order their projects are in', () => {
        expect(forecastPath({}, { basedOn: 'projects', historyProjectIds: ['b', 'a'] })).toBe(forecastPath({}, { basedOn: 'projects', historyProjectIds: ['a', 'b'] }));
    });

    it('the due date stands in its bucket, before the next one, or nowhere past the last', () => {
        const { buckets } = dated.histogram!;
        expect(['2026-12-09', '2026-12-18', '2026-12-30', null].map((d) => dueBucketOf(buckets, d))).toEqual([{ start: '2026-12-09', within: true }, { start: '2026-12-21', within: false }, null, null]);
    });
});
