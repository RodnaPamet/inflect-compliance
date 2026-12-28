/**
 * The PM module's Analytics page (Islestone module A22c, A23d; Islestone's
 * `tests/rendered/analytics.test.tsx`, same licensor; its owner decisions 311
 * to 317, 326, 329, 330, 335 and 336), the default dashboard over the real
 * reads (only `fetch` and the charts' size are stand-ins):
 *
 *   - the counts and every chart, each with its table (the accessible
 *     equivalent), what it counts and over which items, with no axe
 *     violations; each read its own request over the twelve weeks ending
 *     today;
 *   - the last dashboard opened is opened again while it can be seen;
 *   - the burn-up's unit, asked of the server;
 *   - a chart over its bound says so with the count while the others draw;
 *   - time waiting: every person's row and the totals when the server gives
 *     them, the reader's own row alone and no totals otherwise;
 *   - the page in Bulgarian.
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
const mockReplace = jest.fn();
jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn(), replace: mockReplace, prefetch: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn() }),
    usePathname: () => '/t/acme/pm/analytics',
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

import { AnalyticsDashboardPage } from '@/components/pm/analytics/dashboard/DashboardPages';
import { LAST_DASHBOARD_KEY } from '@/components/pm/analytics/dashboard/DashboardView';
import { leadTimeBuckets } from '@/components/pm/analytics/DurationCharts';
import type { CountsResponse, DurationsResponse, FlowResponse, ThroughputResponse, WaitingPartyRow, WaitingResponse } from '@/lib/pm/analytics/types';
import { DEFAULT_DASHBOARD } from '@/lib/pm/analytics/default-dashboard';

import { installFetch, renderTimeline } from '../helpers/pm-timeline-harness';

const TODAY = '2026-11-27';
const frame = { from: '2026-09-05', to: TODAY, asOf: TODAY, timeZone: 'Europe/Sofia', calendarTeamId: null, setAside: [] };

const counts: CountsResponse = { ...frame, open: 12, started: 4, doneInWindow: 30, createdInWindow: 25 };
const throughput: ThroughputResponse = {
    ...frame,
    bin: 'week',
    bins: [
        { start: '2026-11-16', end: '2026-11-22', count: 7, whole: true },
        { start: '2026-11-23', end: TODAY, count: 3, whole: false },
    ],
    total: 10,
    median: 7,
};
const durations: DurationsResponse = {
    ...frame,
    measure: 'cycle',
    cycleTime: { count: 2, p50: 1.5, p85: 3, p95: 3 },
    leadTime: { count: 3, p50: 4, p85: 6.2, p95: 6.2 },
    doneWithoutStarting: 1,
    points: [
        { workItemId: 'w1', key: 'WEB-1', title: 'Ship it', completedOn: '2026-11-26', cycleTime: 1.5, leadTime: 4 },
        { workItemId: 'w2', key: 'WEB-2', title: 'Skip it', completedOn: '2026-11-25', cycleTime: null, leadTime: 6.2 },
    ],
    pointsNewestOnly: false,
    age: [{ workItemId: 'w3', key: 'WEB-3', title: 'Still going', startedOn: '2026-11-10', age: 12.4 }],
    ageTotal: 1,
};
const flow: FlowResponse = {
    ...frame,
    resolution: 'day',
    items: 16,
    days: [
        { date: '2026-11-26', backlog: 2, unstarted: 4, started: 4, done: 6 },
        { date: TODAY, backlog: 2, unstarted: 3, started: 4, done: 7 },
    ],
    burnUp: {
        measure: 'items',
        measures: ['items', 'points'],
        points: [
            { date: '2026-11-26', scope: 15, started: 10, completed: 6 },
            { date: TODAY, scope: 16, started: 11, completed: 7 },
        ],
    },
};
const ZERO = { count: 0, p50: null, p85: null };
const ana: WaitingPartyRow = {
    party: { kind: 'member', userId: 'u-ana', name: 'Ana', active: true },
    waited: 3.5,
    asReviewer: 2,
    items: 2,
    ended: { count: 2, p50: 1, p85: 2.5 },
    waitingNow: 1,
    waitingNowItems: [{ workItemId: 'w9', key: 'WEB-9', title: 'Sign it off', asReviewer: true, age: 4.2 }],
};
const deb: WaitingPartyRow = { party: { kind: 'member', userId: 'u-deb', name: 'Deb', active: false }, waited: 1, asReviewer: 0, items: 1, ended: { count: 1, p50: 1, p85: 1 }, waitingNow: 0, waitingNowItems: [] };
const former: WaitingPartyRow = { party: { kind: 'former' }, waited: 0.5, asReviewer: 0, items: 1, ended: ZERO, waitingNow: 0, waitingNowItems: [] };
const waitingAll: WaitingResponse = {
    ...frame,
    totals: { waited: 5, asReviewer: 2, itemTimeWaiting: 4.5, openItemTime: 18, share: 0.25, items: 4, ended: { count: 3, p50: 1, p85: 2.5 }, waitingNow: 1 },
    self: ana,
    people: [ana, deb, former],
    waitingNowCut: false,
    items: 9,
};
const waitingOwn: WaitingResponse = { ...frame, self: ana, waitingNowCut: false, items: 9 };
const tooLarge = (what: string, count: number, limit: number) => ({ status: 422, body: { error: { code: 'ANALYTICS_TOO_LARGE', message: 'Too many', details: { reason: 'ANALYTICS_TOO_LARGE', what, count, limit } } } });

const ROUTES = {
    'GET /members': { body: [] },
    'GET /dashboards': { body: { dashboards: [], truncated: false, default: DEFAULT_DASHBOARD } },
    'GET /analytics/counts': { body: counts },
    'GET /analytics/throughput': { body: throughput },
    'GET /analytics/durations': { body: durations },
    'GET /analytics/flow': { body: flow },
    'GET /analytics/waiting': { body: waitingAll },
};
const show = () => renderTimeline(<AnalyticsDashboardPage affordances={{ createPersonal: true, createShared: true }} today={TODAY} timeZone="Europe/Sofia" />);
const region = (name: string) => screen.findByRole('region', { name });

afterEach(() => {
    window.localStorage.clear();
    window.history.replaceState(null, '', '/');
    mockLocale = 'en';
    mockReplace.mockReset();
});

describe('the PM Analytics page', () => {
    it('shows the counts and every chart with its table, says what each counts, and has no axe violations', async () => {
        const { calls } = installFetch(ROUTES);
        const { container } = show();
        await waitFor(() => expect(screen.getByTestId('pm-analytics-count-open')).toHaveTextContent('12'));
        expect(screen.getByTestId('pm-analytics-count-done')).toHaveTextContent('30');
        expect(screen.getByTestId('pm-analytics-frame')).toHaveTextContent(/^Days are cut in Europe\/Sofia;/);
        expect(screen.getAllByText('Last 12 weeks, all the work you can see')).toHaveLength(DEFAULT_DASHBOARD.widgets.length);

        const weekly = await region('Throughput');
        expect(await within(weekly).findByText('10 items done; a median of 7 in a whole week.')).toBeInTheDocument();
        expect(within(weekly).getByRole('table', { name: 'Items done per period' })).toBeInTheDocument();
        expect(within(weekly).getByRole('img', { name: '10 items done; a median of 7 in a whole week.' })).toBeInTheDocument();
        fireEvent.click(within(weekly).getByRole('button', { name: 'Show as table' }));
        expect(within(weekly).queryAllByRole('img')).toEqual([]);
        expect(within(weekly).getByRole('rowheader', { name: '2026-11-16' })).toBeInTheDocument();

        const cycle = await region('Cycle time');
        expect(within(cycle).getByText(/2 items done: half within 1\.5 working days, 85% within 3, 95% within 3\./)).toBeInTheDocument();
        expect(within(cycle).getByText(/1 item was done without a recorded start and has no cycle time/)).toBeInTheDocument();
        expect(within(cycle).getByRole('cell', { name: 'No recorded start' })).toBeInTheDocument();
        expect(within(cycle).getByRole('cell', { name: '12.4 days' })).toBeInTheDocument();
        // One dot a completion with a cycle time, one a started item; the lines that fall together share a name.
        expect(cycle.querySelectorAll('circle')).toHaveLength(2);
        expect([...cycle.querySelectorAll('svg text')].map((n) => n.textContent).filter((x) => /^\d+%$/.test(x ?? ''))).toEqual(['50%', '95%']);

        const lead = await region('Lead time');
        expect(within(lead).getByRole('rowheader', { name: '6 to 7 days' })).toBeInTheDocument();

        const cumulative = await region('Cumulative flow');
        expect(within(cumulative).getByText('16 items followed. On the last day: 2 in backlog, 3 unstarted, 4 started, 7 done in the window.')).toBeInTheDocument();
        expect(await region('Burn-up')).toBeInTheDocument();

        const reads = calls.filter((c) => c.path.startsWith('/analytics/'));
        expect([...new Set(reads.map((c) => c.path))].sort()).toEqual(['/analytics/counts', '/analytics/durations', '/analytics/flow', '/analytics/throughput', '/analytics/waiting']);
        expect(reads.filter((c) => c.search.get('from') !== '2026-09-05' || c.search.get('to') !== TODAY)).toEqual([]);
        // The flow and the burn-up in items are one request.
        expect(reads.filter((c) => c.path === '/analytics/flow')).toHaveLength(1);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('opens the last dashboard the reader opened while they can still see it, and otherwise stays', async () => {
        window.localStorage.setItem(LAST_DASHBOARD_KEY, JSON.stringify('d-1'));
        const { calls } = installFetch(ROUTES);
        const first = show();
        await waitFor(() => expect(calls.some((c) => c.path === '/dashboards')).toBe(true));
        await region('Throughput');
        expect(mockReplace).not.toHaveBeenCalled();
        first.unmount();
        installFetch({ ...ROUTES, 'GET /dashboards': { body: { dashboards: [{ id: 'd-1', name: 'Mine', visibility: 'PERSONAL', version: 1, mine: true, createdByFormerMember: false, updatedAt: '2026-11-27T08:00:00.000Z' }], truncated: false, default: DEFAULT_DASHBOARD } } });
        show();
        await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/t/acme/pm/analytics/dashboards/d-1'));
    });

    it('asks the server for the burn-up in points when the team estimates in them', async () => {
        const { calls } = installFetch(ROUTES);
        show();
        fireEvent.click(await screen.findByRole('radio', { name: 'Points' }));
        await waitFor(() => expect(calls.filter((c) => c.path === '/analytics/flow').map((c) => c.search.get('measure'))).toEqual([null, 'points']));
    });

    it('says a chart over its bound is too large, with the count, while the other charts draw', async () => {
        installFetch({ ...ROUTES, 'GET /analytics/flow': tooLarge('items', 20001, 20000), 'GET /analytics/waiting': tooLarge('reviews', 50001, 50000), 'GET /analytics/durations': { status: 500, body: {} } });
        show();
        expect(await within(await region('Cumulative flow')).findByText('These filters and this window follow more than 20,000 items (20,001). Narrow the filters or the window.')).toBeInTheDocument();
        expect(await within(await region('Burn-up')).findByText(/follow more than 20,000 items/)).toBeInTheDocument();
        expect(await within(await region('Time waiting')).findByText('More than 50,000 reviewers were asked in this window (50,001). Narrow the filters or the window.')).toBeInTheDocument();
        expect(await within(await region('Cycle time')).findByRole('alert')).toHaveTextContent('This chart could not be loaded.');
        expect(await screen.findByText('10 items done; a median of 7 in a whole week.')).toBeInTheDocument();
    });

    it("shows time waiting per person when the server gives every row: a deactivated member marked, removed members as one row, what waits now", async () => {
        installFetch(ROUTES);
        show();
        const section = await region('Time waiting');
        expect(await within(section).findByText(/Unstarted and started items spent 25% of their time waiting on someone \(4\.5 of 18 working days\)/)).toBeInTheDocument();
        expect(within(section).getByText(/3 waits ended: a median of 1 working days, 85% within 2\.5\. 1 item waits on someone now\./)).toBeInTheDocument();
        const table = within(section).getByRole('table', { name: 'Time waited on each person and firm in the window, in working days' });
        expect(within(table).getAllByRole('rowheader').map((h) => h.textContent)).toEqual(['Ana', 'Deb (deactivated)', 'Former members']);
        expect(within(table).getByRole('cell', { name: '2: median 1 days, 85% within 2.5' })).toBeInTheDocument();
        const now = within(section).getByRole('table', { name: 'What waits now, the oldest first' });
        expect(within(now).getAllByRole('cell').map((c) => c.textContent)).toEqual(['WEB-9', 'Sign it off', '4.2 days', 'Reviewer']);
        expect(within(section).getByRole('img', { name: /Work waited on Ana for 3\.5 working days, 2 of them as a reviewer\./ })).toBeInTheDocument();
    });

    it('gives a firm that was waited on a row of its own, and names the firm somebody is from beside them (8.4h)', async () => {
        const acme: WaitingPartyRow = { ...deb, party: { kind: 'firm', firmId: 'f-acme', name: 'Acme' }, waited: 6, waitingNow: 1, waitingNowItems: [{ workItemId: 'w8', key: 'WEB-8', title: 'The permit', asReviewer: false, age: 6 }] };
        installFetch({ ...ROUTES, 'GET /analytics/waiting': { body: { ...waitingAll, people: [acme, { ...ana, party: { ...ana.party, firm: 'Acme' } }] } } });
        show();
        const section = await region('Time waiting');
        const table = await within(section).findByRole('table', { name: 'Time waited on each person and firm in the window, in working days' });
        expect(within(table).getAllByRole('rowheader').map((h) => h.textContent)).toEqual(['Acme (firm)', 'Ana · Acme']);
        expect(within(within(section).getByRole('table', { name: 'What waits now, the oldest first' })).getByText('The permit').closest('tr')).toHaveTextContent('Acme (firm)');
    });

    it("shows the reader's own row alone and no totals, and says so, when the server gives no one else's", async () => {
        installFetch({ ...ROUTES, 'GET /analytics/waiting': { body: waitingOwn } });
        show();
        const section = await region('Time waiting');
        expect(await within(section).findByText("You see your own row. Other people's figures and the totals are shown to the module's owners and admins.")).toBeInTheDocument();
        expect(within(section).queryByText(/of their time waiting/)).not.toBeInTheDocument();
        const table = within(section).getByRole('table', { name: 'Time waited on each person and firm in the window, in working days' });
        expect(within(table).getAllByRole('rowheader').map((h) => h.textContent)).toEqual(['Ana']);
    });

    it('reads in Bulgarian', async () => {
        mockLocale = 'bg';
        installFetch(ROUTES);
        const { container } = show();
        expect(await within(await region('Пропускателна способност')).findByText('10 завършени елемента; медиана 7 за цяла седмица.')).toBeInTheDocument();
        expect(await within(await region('Време на изчакване')).findByText(/3 изчаквания са приключили: медиана 1 работни дни, 85% до 2,5\./)).toBeInTheDocument();
        expect(within(await region('Време в работа')).getByText(/1 елемент е завършен без записано започване и няма време в работа\./)).toBeInTheDocument();
        // No sentence fell back to its key.
        expect(container.textContent!.match(/modules\.pm\.\S+/g)).toBeNull();
    });
});

describe('the lead time buckets', () => {
    it('count items by whole working days, with the empty days between', () => {
        expect(leadTimeBuckets(durations.points)).toEqual([[0, 0], [1, 0], [2, 0], [3, 0], [4, 1], [5, 0], [6, 1]]);
        expect(leadTimeBuckets([])).toEqual([]);
    });
});
