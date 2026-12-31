/**
 * Capacity, time off and the workload in the browser (Islestone module A21c;
 * Islestone's `tests/rendered/workload.test.tsx`, sub-phase 3.5, same
 * licensor; its owner decisions 284 to 300 and 303), over the real reads and
 * writes (only `fetch` is a stand-in):
 *
 *   - the Workload page's grid: a real grid with a roving tabindex and
 *     labelled cells carrying allocation, capacity, over capacity, time off
 *     and a filter's share; the row's figures; the Unassigned row; the filters
 *     sent; a cell opening the week's items in a sheet, listed or withheld;
 *   - the ways to rebalance: what the server offers, "Assign to Bob" through
 *     the existing assign write, "Move dates" through the timeline's own
 *     dialog, nothing written before the person confirms;
 *   - "My capacity and time off": the person's dates with their type, "Add
 *     time off" previewing the working days and sending one batch with the
 *     versions of the dates it replaces, a date changed in place, a removal
 *     held behind the undo toast; nothing offered to a caller the server says
 *     may not write; a colleague's dates without a type;
 *   - My Work's line; Settings → Workload; both in the reader's language, and
 *     no axe violations.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => {
    const router = { push: jest.fn(), replace: jest.fn(), prefetch: jest.fn(), refresh: jest.fn(), back: jest.fn() };
    return { useRouter: () => router, usePathname: () => '/t/acme/pm/workload', useSearchParams: () => new URLSearchParams(), useParams: () => ({ tenantSlug: 'acme' }) };
});
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

import { WorkloadSettings } from '@/components/pm/settings/WorkloadSettings';
import { MyWorkloadLine } from '@/components/pm/workload/MyWorkloadLine';
import { TimeOffCalendar } from '@/components/pm/workload/TimeOffCalendar';
import { WorkloadView, type WorkloadPageOptions } from '@/components/pm/workload/WorkloadView';
import { __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';
import type { TimelineData } from '@/lib/pm/work-items/timeline';
import { encodeTimeline } from '@/lib/pm/work-items/timeline-wire';
import type { TimeOffDayData, WorkloadCellData, WorkloadData, WorkloadMembersData, WorkloadPersonRow, WorkloadRebalance } from '@/lib/pm/workload/types';
import { bindDateLocale } from '@inflect/ui/lib/format-date';

import { installFetch, PROJECT, renderTimeline as renderPage, row, TEAM, type Recorded, type Reply } from '../helpers/pm-timeline-harness';

const ALL = { view: true, recordOwnTimeOff: true, manage: true };
const READS_ITEMS: WorkloadPageOptions = { projects: [], teams: [], recipientLists: [], readsItems: true };
const NO_ITEMS: WorkloadPageOptions = { ...READS_ITEMS, readsItems: false };
const MEMBERS = [
    { id: 'u-ada', name: 'Ada', email: 'ada@example.test', image: null },
    { id: 'u-bob', name: 'Bob Builder', email: 'bob@example.test', image: null },
];

const person = (over: Partial<WorkloadPersonRow> & Pick<WorkloadPersonRow, 'userId' | 'name'>): WorkloadPersonRow => ({
    active: true,
    capacity: [2400, 2400],
    weeklyMinutes: [2400, 2400],
    timeOffMinutes: [0, 0],
    timeOffDays: [[], []],
    allocated: [0, 0],
    over: [0, 0],
    share: null,
    later: 0,
    noDates: { count: 0, minutes: 0 },
    notEstimated: 0,
    pointsWork: { count: 0, points: 0 },
    ...over,
});

const ADA = person({
    userId: 'u-ada',
    name: 'Ada',
    capacity: [2400, 1920],
    timeOffMinutes: [0, 480],
    timeOffDays: [[], ['2026-12-01']],
    allocated: [2040, 2760],
    over: [0, 840],
    later: 600,
    noDates: { count: 2, minutes: 180 },
    notEstimated: 3,
    pointsWork: { count: 1, points: 5 },
});

const workload: WorkloadData = {
    weeks: ['2026-11-23', '2026-11-30'],
    today: '2026-11-27',
    timeZone: 'Europe/Sofia',
    people: [
        ADA,
        // His day off is a Saturday, so it takes no hours.
        person({ userId: 'u-bob', name: 'Bob', capacity: [1440, 1440], weeklyMinutes: [1440, 1440], timeOffDays: [['2026-11-28'], []] }),
        person({ userId: 'u-cy', name: 'Cy', active: false, capacity: [0, 0], allocated: [60, 0], over: [60, 0] }),
        person({ userId: 'u-di', name: 'Di', active: false, withoutSeat: true, capacity: [0, 0], allocated: [60, 0], over: [60, 0] }),
    ],
    unassigned: { allocated: [300, 0], share: null, later: 0, noDates: { count: 0, minutes: 0 } },
    calendars: [{ id: 'workspace-default', timeZone: 'Europe/Sofia' }],
    timeSpentCounted: true,
    filters: { userIds: null, projectId: null, teamId: null, recipientListId: null, over: false },
};

/** Ada's over-capacity week. */
const cellOfAda: WorkloadCellData = {
    userId: 'u-ada',
    name: 'Ada',
    active: true,
    week: '2026-11-30',
    capacityMinutes: 1920,
    weeklyMinutes: 2400,
    allocatedMinutes: 2760,
    overMinutes: 840,
    timeOff: [{ day: '2026-12-01', minutes: null }],
    items: [
        {
            id: 'w-1', key: 'WEB-12', title: 'Launch page', projectId: PROJECT, projectName: 'Website', startDate: '2026-11-30', dueDate: '2026-12-04',
            estimateMinutes: 2400, remainingMinutes: 2400, minutes: 2400, reason: 'SPREAD', workingDays: 5, from: '2026-11-30', to: '2026-12-04',
        },
        {
            id: 'w-2', key: 'WEB-3', title: 'Old bug', projectId: PROJECT, projectName: 'Website', startDate: null, dueDate: '2026-11-10',
            estimateMinutes: 480, remainingMinutes: 360, minutes: 360, reason: 'OVERDUE', workingDays: 1, from: '2026-11-30', to: '2026-11-30',
        },
    ],
    moreItems: 0,
    otherProjectsMinutes: 0,
    itemsShown: true,
    timeSpentCounted: true,
    rebalance: null,
    rebalanceNote: null,
};

const rebalance: WorkloadRebalance = {
    items: [
        {
            id: 'w-1', key: 'WEB-12', title: 'Launch page', projectId: PROJECT, minutes: 2400, startDate: '2026-11-30', dueDate: '2026-12-04',
            assignTo: [{ userId: 'u-bob', name: 'Bob Builder', freeMinutes: 1800 }],
            moveTo: { startDate: '2026-12-07', dueDate: '2026-12-11', from: '2026-12-07', to: '2026-12-11' },
        },
        { id: 'w-2', key: 'WEB-3', title: 'Old bug', projectId: PROJECT, minutes: 360, startDate: null, dueDate: '2026-11-10', assignTo: [], moveTo: null },
    ],
    dueDuringTimeOff: [{ id: 'w-4', key: 'WEB-4', title: 'Copy review', dueDate: '2026-12-01' }],
    offered: { assign: true, moveDates: true },
    assignUnavailable: false,
    searchWeeks: 26,
};

const day = (over: Partial<TimeOffDayData> = {}): TimeOffDayData => ({ userId: 'u-ada', day: '2026-11-26', minutes: null, version: 1, updatedByUserId: 'u-ada', type: 'SICK', ...over });

/** The dates in the window asked for, as the route answers. */
const timeOff =
    (days: TimeOffDayData[], typeShown = true): Reply =>
    ({ search }) => {
        const [from, to] = [search.get('from')!, search.get('to')!];
        return {
            body: {
                userId: search.get('userId') ?? 'u-ada',
                from,
                to,
                typeShown,
                days: days.filter((d) => d.day >= from && d.day <= to),
                calendar: { workingWeekdays: [1, 2, 3, 4, 5], holidays: ['2026-12-02'] },
            },
        };
    };

const pageRoutes = (cell: WorkloadCellData = cellOfAda): Record<string, Reply> => ({
    'GET /workload': { body: workload },
    'GET /workload/cell': { body: cell },
    'GET /time-off': timeOff([day()]),
    'GET /members': { body: MEMBERS },
    'GET /members/u-ada/capacity': { body: { userId: 'u-ada', defaultWeeklyMinutes: 2400, currentWeek: '2026-11-23', rows: [] } },
});
const page = (options: WorkloadPageOptions = READS_ITEMS, serverFilters?: Record<string, string>) => (
    <WorkloadView affordances={ALL} userId="u-ada" today="2026-11-27" options={options} serverFilters={serverFilters} />
);
const wrote = (calls: Recorded[]) => calls.filter((c) => c.method !== 'GET');
const openAdasWeek = async () => {
    fireEvent.click(within(await screen.findByRole('grid', { name: /Workload by week/ })).getByRole('gridcell', { name: /^Ada, week of 30 Nov 2026/ }));
};

beforeEach(() => {
    __resetPendingUndoToastsForTest();
    mockLocale = 'en';
    bindDateLocale('en');
});
afterAll(() => bindDateLocale('en'));

describe('the Workload page', () => {
    it('shows allocation against capacity by week in a labelled grid, moves focus by arrow keys, and has no axe violations', async () => {
        const { calls } = installFetch(pageRoutes());
        const { container } = renderPage(page());
        const grid = await screen.findByRole('grid', { name: 'Workload by week, 23 Nov 2026 – 14 Feb 2027' });
        const first = within(grid).getByRole('gridcell', { name: 'Ada, week of 23 Nov 2026, allocated: 34h of 40h' });
        expect(first).toHaveAttribute('tabindex', '0');
        expect(first).toHaveTextContent('34h of 40h');
        const over = within(grid).getByRole('gridcell', { name: 'Ada, week of 30 Nov 2026, allocated: 46h of 32h, over by 14h; time off 8h, on 1 day' });
        expect(over).toHaveTextContent('Over by 14h');
        expect(over).toHaveTextContent('Time off 8h');
        expect(over).toHaveAttribute('data-over', 'true');
        expect(first).not.toHaveAttribute('data-over');
        // Time off that takes no hours is not said to be of 0h.
        expect(within(grid).getByRole('gridcell', { name: 'Bob, week of 23 Nov 2026, allocated: 0h of 24h' })).not.toHaveTextContent('Time off');
        // The row ends with what could not be placed.
        const figures = screen.getByTestId('pm-workload-figures-u-ada');
        expect(figures).toHaveTextContent('No dates: 2 · 3h');
        expect(figures).toHaveTextContent('Not estimated: 3');
        expect(figures).toHaveTextContent('Points work: 1 · 5 points');
        expect(figures).toHaveTextContent('Later: 10h');
        // A deactivated member with work, and the work assigned to nobody.
        expect(within(grid).getByRole('gridcell', { name: 'Cy, week of 23 Nov 2026, allocated: 1h of 0h, over by 1h' })).toBeInTheDocument();
        expect(within(grid).getByTestId('pm-workload-row-u-cy')).toHaveTextContent('Deactivated');
        expect(within(grid).getByTestId('pm-workload-row-u-cy')).not.toHaveTextContent('No seat');
        // Somebody who has no seat in the module is not said to be deactivated.
        expect(within(grid).getByTestId('pm-workload-row-u-di')).toHaveTextContent('No seat');
        expect(within(grid).getByTestId('pm-workload-row-u-di')).not.toHaveTextContent('Deactivated');
        expect(within(grid).getByRole('gridcell', { name: 'Unassigned, week of 23 Nov 2026, allocated: 5h' })).toBeInTheDocument();
        act(() => first.focus());
        fireEvent.keyDown(first, { key: 'ArrowRight' });
        expect(over).toHaveFocus();
        fireEvent.keyDown(over, { key: 'ArrowDown' });
        expect(within(grid).getByRole('gridcell', { name: 'Bob, week of 30 Nov 2026, allocated: 0h of 24h' })).toHaveFocus();
        expect(await screen.findByTestId('pm-my-capacity')).toHaveTextContent("40h a week (the workspace's default)");
        // The first read names no week: the current one is the server's to work out.
        expect(calls.find((c) => c.path === '/workload')!.search.toString()).toBe('weeks=12');
        await screen.findByRole('gridcell', { name: 'Thu, 26 November 2026: time off, Whole day, Sick' });
        // The rule that a name holds the text a person sees is off by default.
        expect(await axe(container, { rules: { 'label-content-name-mismatch': { enabled: true } } })).toHaveNoViolations();
    });

    it('moves by twelve weeks and never before the current one', async () => {
        const { calls } = installFetch(pageRoutes());
        renderPage(page());
        await screen.findByRole('grid', { name: /Workload by week/ });
        expect(screen.getByRole('button', { name: 'Previous weeks' })).toBeDisabled();
        fireEvent.click(screen.getByRole('button', { name: 'Next weeks' }));
        expect(screen.getByTestId('pm-workload-range')).toHaveTextContent('15 Feb – 09 May 2027');
        await waitFor(() => expect(calls.filter((c) => c.path === '/workload').at(-1)!.search.get('from')).toBe('2027-02-15'));
        fireEvent.click(await screen.findByRole('button', { name: 'Previous weeks' }));
        expect(screen.getByTestId('pm-workload-range')).toHaveTextContent('23 Nov 2026 – 14 Feb 2027');
        expect(screen.getByRole('button', { name: 'Previous weeks' })).toBeDisabled();
    });

    it("opens a week's items in a sheet, each with its hours and why, and has no axe violations", async () => {
        const { calls } = installFetch(pageRoutes());
        renderPage(page());
        const grid = await screen.findByRole('grid', { name: /Workload by week/ });
        fireEvent.keyDown(within(grid).getByRole('gridcell', { name: /^Ada, week of 30 Nov 2026/ }), { key: 'Enter' });
        const sheet = await screen.findByTestId('pm-workload-cell-sheet');
        await waitFor(() => expect(within(sheet).getByTestId('pm-workload-cell-summary')).toHaveTextContent('46h allocated of 32h, over by 14h'));
        expect(Object.fromEntries(calls.find((c) => c.path === '/workload/cell')!.search)).toEqual({ userId: 'u-ada', week: '2026-11-30' });
        expect(sheet).toHaveTextContent('Time off: 1 Dec (whole day)');
        const table = within(sheet).getByTestId('pm-workload-cell-table');
        expect(table).toHaveTextContent('WEB-12');
        expect(table).toHaveTextContent('Spread over 5 working days, 30 Nov to 4 Dec');
        expect(table).toHaveTextContent('Overdue: on the next working day');
        expect(table).toHaveTextContent('6h left of 8h');
        // The shared DataTable's row-click chevron column has an empty header (a mirrored primitive): excused as every table test does.
        expect(await axe(sheet, { rules: { 'empty-table-header': { enabled: false } } })).toHaveNoViolations();
    });

    it('says the hours it may not name as one line, and no item of them (8.4b)', async () => {
        installFetch(pageRoutes({ ...cellOfAda, items: [cellOfAda.items[0]!], otherProjectsMinutes: 360 }));
        renderPage(page());
        await openAdasWeek();
        const sheet = await screen.findByTestId('pm-workload-cell-sheet');
        expect(await within(sheet).findByTestId('pm-workload-cell-other-projects')).toHaveTextContent('Other projects: 6h');
        expect(within(sheet).getByTestId('pm-workload-cell-table')).toHaveTextContent('WEB-12');
    });

    it('with nothing but such hours shows no empty table beside them', async () => {
        installFetch(pageRoutes({ ...cellOfAda, items: [], otherProjectsMinutes: 2760 }));
        renderPage(page());
        await openAdasWeek();
        expect(await screen.findByTestId('pm-workload-cell-other-projects')).toHaveTextContent('Other projects: 46h');
        expect(screen.queryByTestId('pm-workload-cell-table')).toBeNull();
    });

    it('withholds the items from a caller who may not read work items', async () => {
        const { calls } = installFetch(pageRoutes({ ...cellOfAda, items: [], itemsShown: false }));
        renderPage(page(NO_ITEMS));
        await openAdasWeek();
        expect(await screen.findByText('You cannot see work items, so the items are not listed.')).toBeInTheDocument();
        expect(screen.queryByTestId('pm-workload-cell-table')).toBeNull();
        // Nor is the roster, which asks to read work items, read for them.
        expect(calls.some((c) => c.path === '/members')).toBe(false);
    });

    it("sends the address's filters with the first read and shows a project's share", async () => {
        const shared: WorkloadData = { ...workload, people: [{ ...ADA, share: [600, 0] }], unassigned: null, filters: { ...workload.filters, projectId: 'p-web', over: true } };
        const { calls } = installFetch({ ...pageRoutes(), 'GET /workload': { body: shared } });
        renderPage(page({ ...NO_ITEMS, projects: [{ id: 'p-web', name: 'Website' }] }, { projectId: 'p-web', over: 'true' }));
        const grid = await screen.findByRole('grid', { name: /Workload by week/ });
        expect(Object.fromEntries(calls.find((c) => c.path === '/workload')!.search)).toEqual({ weeks: '12', projectId: 'p-web', over: 'true' });
        expect(within(grid).getByRole('gridcell', { name: 'Ada, week of 23 Nov 2026, allocated: 34h of 40h; 10h of 34h in Website' })).toHaveTextContent('10h of 34h in Website');
        expect(within(grid).queryByTestId('pm-workload-row-unassigned')).toBeNull();
    });

    it('asks to narrow a workload too large to place, and does not call it a failure', async () => {
        installFetch({ ...pageRoutes(), 'GET /workload': { status: 422, body: { error: { code: 'WORKLOAD_TOO_LARGE', message: 'This places more than 20000 work items; narrow it.' } } } });
        renderPage(page());
        expect(await screen.findByText('Too much to show at once: narrow it with the filters.')).toHaveAttribute('role', 'alert');
        expect(screen.queryByText('Workload could not be loaded.')).toBeNull();
    });
});

describe('the ways to rebalance', () => {
    it('lists them for an over-capacity week, each named by its act, and has no axe violations', async () => {
        installFetch(pageRoutes({ ...cellOfAda, rebalance }));
        renderPage(page());
        await openAdasWeek();
        const ways = await screen.findByRole('region', { name: 'Ways to rebalance' });
        const [first, second] = within(ways).getAllByTestId('pm-workload-rebalance-item');
        expect(first).toHaveTextContent('WEB-12 Launch page 40h this week');
        expect(within(first!).getByRole('button', { name: 'Assign to Bob Builder' })).toBeInTheDocument();
        expect(first).toHaveTextContent('30h free that week');
        expect(within(first!).getByRole('button', { name: 'Move dates to 07 – 11 Dec 2026' })).toBeInTheDocument();
        expect(second).toHaveTextContent('Nobody else on this project has room in every week it covers.');
        expect(second).toHaveTextContent('No later dates fit within 26 weeks.');
        expect(within(ways).getByTestId('pm-workload-rebalance-time-off')).toHaveTextContent('WEB-4 Copy review is due on 01 Dec 2026, a day Ada is off.');
        // The word Islestone's decisions ban never appears.
        expect(ways.textContent).not.toMatch(/suggest/i);
        expect(await axe(ways)).toHaveNoViolations();
    });

    it('offers only the acts the server says the viewer may make', async () => {
        installFetch(pageRoutes({ ...cellOfAda, rebalance: { ...rebalance, offered: { assign: false, moveDates: true }, items: rebalance.items.map((i) => ({ ...i, assignTo: [] })) } }));
        renderPage(page());
        await openAdasWeek();
        const ways = await screen.findByRole('region', { name: 'Ways to rebalance' });
        expect(within(ways).queryByRole('button', { name: /^Assign to/ })).toBeNull();
        expect(ways).not.toHaveTextContent('Nobody else on this project');
        expect(within(ways).getByRole('button', { name: 'Move dates to 07 – 11 Dec 2026' })).toBeInTheDocument();
    });

    it('"Assign to Bob" opens the assign picker with Bob chosen and sends the existing assign write with If-Match', async () => {
        const item = row(12, { id: 'w-1', assigneeId: 'u-ada', version: 6 });
        const detail = (over = {}) => ({ ...item, state: { id: 'st-todo', name: 'Todo', category: 'UNSTARTED' }, labels: [], ...over });
        const { calls } = installFetch({
            ...pageRoutes({ ...cellOfAda, rebalance }),
            'GET /work-items/w-1': { body: detail() },
            'POST /work-items/w-1/assign': { body: detail({ assigneeId: 'u-bob', version: 7 }) },
        });
        renderPage(page());
        await openAdasWeek();
        fireEvent.click(await screen.findByRole('button', { name: 'Assign to Bob Builder' }));
        expect(await screen.findByText('Bob Builder has 30h free that week and stays within capacity in every week it covers.')).toBeInTheDocument();
        // The picker shows the person already chosen.
        await waitFor(() => expect(screen.getByRole('combobox', { name: 'Assignee' })).toHaveTextContent('Bob Builder'));
        // Nothing is written until the person confirms.
        expect(wrote(calls)).toEqual([]);
        const reads = calls.filter((c) => c.path === '/workload').length;
        fireEvent.click(screen.getByRole('button', { name: 'Assign' }));
        await waitFor(() => expect(wrote(calls)).toHaveLength(1));
        expect(wrote(calls)[0]).toMatchObject({ method: 'POST', path: '/work-items/w-1/assign', body: { assigneeId: 'u-bob' }, ifMatch: '"6"' });
        // A work-item write reads the grid again: the server computes the allocation.
        await waitFor(() => expect(calls.filter((c) => c.path === '/workload').length).toBeGreaterThan(reads));
    });

    it('"Move dates" opens Change dates over the item\'s project timeline with the dates found, and sends the PATCH with If-Match', async () => {
        const timeline: TimelineData = {
            asOf: '2026-11-27',
            rows: [
                {
                    id: 'w-1', key: 'WEB-12', title: 'Launch page', projectId: PROJECT, teamId: TEAM, typeId: 'type-1', stateCategory: 'UNSTARTED', assigneeId: 'u-ada', parentId: null,
                    sortKey: 'a1', startDate: '2026-11-30', dueDate: '2026-12-04', actualStart: null, actualFinish: null, milestoneId: null, calendarId: 'cal-1', version: 6, context: false,
                },
            ],
            edges: [],
            calendars: [{ id: 'cal-1', teamId: TEAM, timeZone: 'UTC', workingWeekdays: [1, 2, 3, 4, 5], holidays: [] }],
            milestones: [],
            projects: [{ id: PROJECT, name: 'Website', keyPrefix: 'WEB', dueDate: null, archived: false }],
            hiddenDependencies: 0,
            omittedContextRows: 0,
        };
        const { calls } = installFetch({
            ...pageRoutes({ ...cellOfAda, rebalance }),
            'GET /work-items/timeline': { body: encodeTimeline(timeline) },
            'PATCH /work-items/w-1': { body: row(12, { id: 'w-1', startDate: '2026-12-07', dueDate: '2026-12-11', version: 7 }) },
        });
        renderPage(page());
        await openAdasWeek();
        fireEvent.click(await screen.findByRole('button', { name: 'Move dates to 07 – 11 Dec 2026' }));
        await screen.findByTestId('pm-change-dates-dialog');
        expect(Object.fromEntries(calls.find((c) => c.path === '/work-items/timeline')!.search)).toEqual({ projectId: PROJECT });
        expect(document.getElementById('pm-change-dates-start')!.textContent).toMatch(/7/);
        expect(document.getElementById('pm-change-dates-due')!.textContent).toMatch(/11/);
        expect(wrote(calls)).toEqual([]);
        fireEvent.click(screen.getByRole('button', { name: 'Change dates' }));
        await waitFor(() => expect(wrote(calls)).toHaveLength(1));
        expect(wrote(calls)[0]).toMatchObject({ method: 'PATCH', path: '/work-items/w-1', body: { startDate: '2026-12-07', dueDate: '2026-12-11' }, ifMatch: '"6"' });
    });

    it('says when a week is too far ahead for them', async () => {
        installFetch(pageRoutes({ ...cellOfAda, rebalanceNote: 'TOO_FAR_AHEAD' }));
        renderPage(page());
        await openAdasWeek();
        expect(await screen.findByText('Ways to rebalance are worked out for weeks up to a year ahead.')).toBeInTheDocument();
        expect(screen.queryByRole('region', { name: 'Ways to rebalance' })).toBeNull();
    });
});

describe("My Work's line", () => {
    it("says this week's and next week's load, the over week as such, and links to the Workload page", async () => {
        const { calls } = installFetch({ 'GET /workload': { body: { ...workload, people: [ADA], unassigned: null } } });
        renderPage(<MyWorkloadLine userId="u-ada" />);
        const line = await screen.findByTestId('pm-my-workload-line');
        expect(line).toHaveTextContent('Your workload: This week 34h of 40h · next week over by 14h');
        expect(within(line).getByRole('link', { name: 'Open Workload' })).toHaveAttribute('href', '/t/acme/pm/workload?userId=u-ada');
        expect(Object.fromEntries(calls.find((c) => c.path === '/workload')!.search)).toEqual({ weeks: '2', userId: 'me' });
    });

    it('is hidden when the person has no counted work in either week', async () => {
        const { calls } = installFetch({ 'GET /workload': { body: { ...workload, people: [person({ userId: 'u-ada', name: 'Ada' })], unassigned: null } } });
        renderPage(<MyWorkloadLine userId="u-ada" />);
        await waitFor(() => expect(calls).toHaveLength(1));
        expect(screen.queryByTestId('pm-my-workload-line')).toBeNull();
    });

    it('is written in the reader\'s language', async () => {
        mockLocale = 'bg';
        installFetch({ 'GET /workload': { body: { ...workload, people: [ADA], unassigned: null } } });
        renderPage(<MyWorkloadLine userId="u-ada" />);
        expect(await screen.findByTestId('pm-my-workload-line')).toHaveTextContent('Тази седмица 34 ч от 40 ч · следващата седмица с 14 ч над капацитета');
    });
});

describe('time off', () => {
    const calendar = <TimeOffCalendar personId="u-ada" today="2026-11-27" canWrite idPrefix="t" />;
    const SICK_DAY = 'Thu, 26 November 2026: time off, Whole day, Sick';

    it("shows the person's own dates with their type, those of the next month the grid draws too", async () => {
        const { calls } = installFetch({ 'GET /time-off': timeOff([day(), day({ day: '2026-11-25', minutes: 240, type: 'VACATION' }), day({ day: '2026-12-03', type: 'OTHER', updatedByUserId: 'u-bob' })]) });
        const { container } = renderPage(calendar);
        const grid = screen.getByRole('grid', { name: 'Time off in November 2026' });
        // Until the read answers, no date is said to be free.
        expect(within(grid).getByRole('gridcell', { name: 'Thu, 26 November 2026' })).toBeInTheDocument();
        expect(await within(grid).findByRole('gridcell', { name: SICK_DAY })).toBeInTheDocument();
        expect(within(grid).getByRole('gridcell', { name: 'Wed, 25 November 2026: time off, 4h, Vacation' })).toBeInTheDocument();
        expect(within(grid).getByRole('gridcell', { name: 'Thu, 3 December 2026: time off, Whole day, Other, Recorded by someone else' })).toBeInTheDocument();
        expect(within(grid).getByRole('gridcell', { name: 'Fri, 27 November 2026: no time off' })).toHaveAttribute('aria-current', 'date');
        expect(within(grid).getByRole('gridcell', { name: 'Wed, 2 December 2026: no time off, Holiday' })).toHaveTextContent('2Holiday');
        expect(calls[0]!.search.toString()).toBe('from=2026-10-26&to=2026-12-06');
        expect(await axe(container)).toHaveNoViolations();
    });

    it("shows a colleague's dates and hours without a type, and offers no writes", async () => {
        const { type: _type, ...untyped } = day({ userId: 'u-bob', updatedByUserId: 'u-bob' });
        installFetch({ 'GET /time-off': timeOff([untyped], false) });
        renderPage(<TimeOffCalendar userId="u-bob" personId="u-bob" today="2026-11-27" canWrite={false} idPrefix="t" />);
        const cell = await screen.findByRole('gridcell', { name: 'Thu, 26 November 2026: time off, Whole day' });
        expect(cell).toHaveTextContent('26Whole day');
        expect(screen.queryByRole('button', { name: 'Add time off' })).toBeNull();
        fireEvent.click(cell);
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it("adds time off: previews the working days and sends one batch with the replaced date's version", async () => {
        const { calls } = installFetch({
            'GET /time-off': timeOff([day({ day: '2026-11-27', version: 3, minutes: 120, type: 'OTHER' })]),
            'PUT /time-off/days': { body: { userId: 'u-ada', days: [], removed: [] } },
        });
        renderPage(calendar);
        fireEvent.click(await screen.findByRole('button', { name: 'Add time off' }));
        const dialog = await screen.findByRole('dialog');
        // Opened on today, a date that already holds time off.
        await waitFor(() => expect(within(dialog).getByTestId('pm-time-off-preview')).toHaveTextContent('Fri, 27 November 2026 replaces 2h'));
        expect(within(dialog).getByText('The time off already on 1 date is replaced.')).toBeInTheDocument();
        expect(within(dialog).getByRole('radiogroup', { name: 'Type' })).toHaveAccessibleDescription('Only the person and whoever manages workload see the type.');
        // A date left out is not sent, and none is no time off.
        fireEvent.click(within(dialog).getByRole('button', { name: 'Leave out Fri, 27 November 2026' }));
        expect(within(dialog).getByRole('heading', { name: 'No working days chosen' })).toBeInTheDocument();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        expect(await within(dialog).findByRole('alert')).toHaveTextContent('No working days in these dates.');
        expect(wrote(calls)).toEqual([]);
        fireEvent.click(within(dialog).getByRole('button', { name: 'Keep Fri, 27 November 2026' }));
        fireEvent.click(within(dialog).getByRole('radio', { name: 'Sick' }));
        expect(await axe(dialog)).toHaveNoViolations();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(wrote(calls)).toHaveLength(1));
        expect(wrote(calls)[0]).toMatchObject({ method: 'PUT', path: '/time-off/days', body: { days: [{ day: '2026-11-27', minutes: null, type: 'SICK', version: 3 }] } });
    });

    it("keeps what was typed and shows the server's sentence when a date changed meanwhile", async () => {
        installFetch({
            'GET /time-off': timeOff([day({ version: 2 })]),
            'PUT /time-off/days': { status: 409, body: { error: { code: 'CONFLICT', message: 'Time off on some of these dates changed since you read it.' } } },
        });
        renderPage(calendar);
        fireEvent.click(await screen.findByRole('gridcell', { name: SICK_DAY }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('radio', { name: 'Vacation' }));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        expect(await within(dialog).findByRole('alert')).toHaveTextContent('Time off on some of these dates changed since you read it.');
        expect(within(dialog).getByRole('radio', { name: 'Vacation' })).toBeChecked();
    });

    it('changes one date in place under its version, and holds a removal behind the undo toast', async () => {
        const { calls } = installFetch({
            'GET /time-off': timeOff([day({ version: 2 })]),
            'PUT /time-off/days': { body: { userId: 'u-ada', days: [], removed: [] } },
            'POST /time-off/days/remove': { body: { userId: 'u-ada', days: [], removed: ['2026-11-26'] } },
        });
        renderPage(calendar);
        fireEvent.keyDown(await screen.findByRole('gridcell', { name: SICK_DAY }), { key: 'Enter' });
        let dialog = await screen.findByRole('dialog', { name: 'Time off on Thu, 26 November 2026' });
        fireEvent.click(within(dialog).getByRole('radio', { name: 'Some hours each day' }));
        const hours = within(dialog).getByRole('textbox', { name: 'Hours off each day' });
        expect(hours).toHaveValue('4h');
        fireEvent.change(hours, { target: { value: '2h 30m' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(wrote(calls)).toHaveLength(1));
        expect(wrote(calls)[0]!.body).toEqual({ days: [{ day: '2026-11-26', minutes: 150, type: 'SICK', version: 2 }] });
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

        fireEvent.keyDown(await screen.findByRole('gridcell', { name: SICK_DAY }), { key: 'Enter' });
        dialog = await screen.findByRole('dialog', { name: 'Time off on Thu, 26 November 2026' });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
        // It leaves the calendar at once, and comes back undone; nothing was sent.
        expect(await screen.findByRole('gridcell', { name: 'Thu, 26 November 2026: no time off' })).toBeInTheDocument();
        fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
        expect(await screen.findByRole('gridcell', { name: SICK_DAY })).toBeInTheDocument();
        expect(calls.some((c) => c.path === '/time-off/days/remove')).toBe(false);
    });

    it('is written, and its hours read, in Bulgarian', async () => {
        mockLocale = 'bg';
        bindDateLocale('bg');
        const { calls } = installFetch({ 'GET /time-off': timeOff([day({ version: 2, minutes: 150, type: 'VACATION' })]), 'PUT /time-off/days': { body: { userId: 'u-ada', days: [], removed: [] } } });
        renderPage(calendar);
        fireEvent.click(await screen.findByRole('gridcell', { name: /26 ноември 2026.*: отсъствие, 2 ч 30 мин, Отпуск$/ }));
        const dialog = await screen.findByRole('dialog');
        const hours = within(dialog).getByRole('textbox', { name: 'Часове отсъствие на ден' });
        expect(hours).toHaveValue('2 ч 30 мин');
        fireEvent.change(hours, { target: { value: '3 ч 15 мин' } });
        fireEvent.click(within(dialog).getByRole('radio', { name: 'Болничен' }));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Запазване' }));
        await waitFor(() => expect(wrote(calls)).toHaveLength(1));
        expect(wrote(calls)[0]!.body).toEqual({ days: [{ day: '2026-11-26', minutes: 195, type: 'SICK', version: 2 }] });
    });
});

describe('Settings → Workload', () => {
    const members: WorkloadMembersData = {
        defaultWeeklyMinutes: 2400,
        currentWeek: '2026-11-23',
        teams: [{ id: 'team-1', name: 'Ops' }],
        members: [
            { userId: 'u-ada', name: 'Ada', active: true, inForce: null, next: null },
            {
                userId: 'u-bob',
                name: 'Bob',
                active: true,
                inForce: { id: 'mc-1', userId: 'u-bob', effectiveFrom: '2026-11-02', weeklyMinutes: 1440, calendarTeamId: 'team-1', version: 1, createdAt: '2026-11-01T00:00:00.000Z' },
                next: { id: 'mc-2', userId: 'u-bob', effectiveFrom: '2026-11-30', weeklyMinutes: 1800, calendarTeamId: null, version: 4, createdAt: '2026-11-01T00:00:00.000Z' },
            },
        ],
    };
    const settingsRoutes: Record<string, Reply> = {
        'GET /workload-settings': { body: { defaultWeeklyMinutes: 2400, version: 3 } },
        'GET /workload/members': { body: members },
        'GET /time-off': timeOff([]),
        'PUT /workload-settings': { body: { defaultWeeklyMinutes: 2250, version: 4 } },
        'PUT /members/u-bob/capacity': { body: members.members[1]!.next },
    };
    const settings = <WorkloadSettings affordances={ALL} today="2026-11-27" />;

    it("lists members' capacity, changes it from a Monday with the row's version, and has no axe violations", async () => {
        const { calls } = installFetch(settingsRoutes);
        const { container } = renderPage(settings);
        const table = await screen.findByTestId('pm-workload-members');
        const rowOf = (name: string) => within(table).getByRole('button', { name: `Change capacity: ${name}` }).closest('tr')!;
        expect(rowOf('Bob')).toHaveTextContent('24h');
        expect(rowOf('Bob')).toHaveTextContent('Ops');
        expect(rowOf('Bob')).toHaveTextContent('30h from 30 Nov 2026');
        expect(rowOf('Ada')).toHaveTextContent('Default (40h)');
        await screen.findByRole('grid', { name: 'Time off in November 2026' });
        expect(await axe(container)).toHaveNoViolations();
        fireEvent.click(screen.getByRole('button', { name: 'Change capacity: Bob' }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.change(within(dialog).getByRole('textbox', { name: 'Hours a week' }), { target: { value: '32h' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(wrote(calls)).toHaveLength(1));
        // The next Monday (30 Nov) already holds Bob's change: its version is named.
        expect(wrote(calls)[0]).toMatchObject({ path: '/members/u-bob/capacity', body: { effectiveFrom: '2026-11-30', weeklyMinutes: 1920, calendarTeamId: 'team-1' }, ifMatch: '"4"' });
    });

    it('saves the default by the version read, and refuses more than 100 hours without asking the server', async () => {
        const { calls } = installFetch(settingsRoutes);
        renderPage(settings);
        const field = await screen.findByRole('textbox', { name: 'Hours a week' });
        expect(field).toHaveValue('40h');
        fireEvent.change(field, { target: { value: '101h' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save default' }));
        expect(await screen.findByText('Enter 0h to 100h.')).toBeInTheDocument();
        expect(wrote(calls)).toEqual([]);
        fireEvent.change(field, { target: { value: '37h 30m' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save default' }));
        await waitFor(() => expect(wrote(calls)).toHaveLength(1));
        expect(wrote(calls)[0]).toMatchObject({ method: 'PUT', path: '/workload-settings', body: { defaultWeeklyMinutes: 2250 }, ifMatch: '"3"' });
    });

    it('shows the default read-only and no members to a caller who may not manage workload', async () => {
        const { calls } = installFetch(settingsRoutes);
        renderPage(<WorkloadSettings affordances={{ view: true, recordOwnTimeOff: true, manage: false }} today="2026-11-27" />);
        expect(await screen.findByTestId('pm-workload-default-value')).toHaveTextContent('40h a week');
        expect(screen.queryByTestId('pm-workload-members')).toBeNull();
        expect(calls.map((c) => c.path)).toEqual(['/workload-settings']);
    });
});
