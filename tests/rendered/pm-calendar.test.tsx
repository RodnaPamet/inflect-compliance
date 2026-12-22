/**
 * The calendar view (Islestone module A17; Islestone's `calendar.test.tsx`,
 * same licensor; its owner decisions 241 and 242).
 *
 * The month grid's own behaviour, as the compliance calendar's tests hold it:
 * seven weekday headers from the week start and a fixed 6×7 grid; chips with
 * "+N more" past the cap; today marked; a day selected by a click anywhere
 * in its cell outside a chip, by Enter, never by a chip; the cursor only
 * when the grid selects; plus the roving tabindex and arrow, Home and End
 * keys.
 *
 * The view over its read: chips on their due dates, closed ones struck, the
 * summary line counting undated items and naming what is omitted, holidays
 * and non-working days shaded, milestone and project due-date diamonds
 * linking to them, cycle bands; the day panel; "Move to date…" (the
 * keyboard's way) opening the timeline's "Change dates" with the due date and
 * start moved by the same number of days, the preview over the project's
 * timeline, and the PATCH with If-Match; a parent whose dates follow its
 * sub-items refused with a sentence; a reader who does not edit work items
 * offered no move; a too large window asks to narrow the filter; no axe
 * violations.
 *
 * As a layout of the work-item pages: remembered per view, read instead of
 * the list, saved in a view with its settings.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { useState } from 'react';

jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock());
jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), prefetch: jest.fn(), refresh: jest.fn(), back: jest.fn() }),
    usePathname: () => '/t/acme/pm/projects/WEB',
    useSearchParams: () => new URLSearchParams(),
    useParams: () => ({ tenantSlug: 'acme' }),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

import { CalendarMonth, type CalendarMonthProps } from '@/components/pm/work-items/calendar/CalendarMonth';
import { CalendarView } from '@/components/pm/work-items/calendar/CalendarView';
import { itemsByDay } from '@/components/pm/work-items/calendar/calendar-model';
import { DEFAULT_CALENDAR_SETTINGS, type CalendarSettings } from '@/components/pm/work-items/calendar/calendar-settings';
import { WorkItemsView } from '@/components/pm/work-items/WorkItemsView';
import type { CalendarItem, CalendarResponse } from '@/lib/pm/work-items/calendar';
import type { TimelineData, TimelineRow } from '@/lib/pm/work-items/timeline';
import { encodeTimeline } from '@/lib/pm/work-items/timeline-wire';

import { installFetch, PROJECT, renderTimeline, row as listRow, TEAM } from '../helpers/pm-timeline-harness';

function item(id: string, n: number, over: Partial<CalendarItem> = {}): CalendarItem {
    return {
        id,
        key: `WEB-${n}`,
        title: `Item ${n}`,
        projectId: PROJECT,
        teamId: TEAM,
        typeId: 'type-1',
        stateCategory: 'UNSTARTED',
        assigneeId: null,
        parentId: null,
        cycleId: null,
        milestoneId: null,
        startDate: null,
        dueDate: '2026-03-03',
        version: 4,
        ...over,
    };
}

const MONTH = new Date('2026-03-01T00:00:00Z');
const WINDOW = { from: '2026-02-23', to: '2026-04-05' };

// ─── The month grid ────────────────────────────────────────────────────

function grid(over: Partial<CalendarMonthProps> = {}) {
    const props: CalendarMonthProps = {
        month: MONTH,
        todayYmd: '2026-03-04',
        items: new Map(),
        cycles: new Map(),
        markers: new Map(),
        dayKind: () => null,
        onOpenItem: jest.fn(),
        movable: new Set(),
        onMoveRequest: jest.fn(),
        onDropItem: jest.fn(),
        markerHref: () => '/t/acme/pm/projects/WEB',
        ...over,
    };
    return renderTimeline(<CalendarMonth {...props} />);
}

describe('<CalendarMonth />', () => {
    it('renders 7 weekday headers from the week start and a fixed 6×7 day grid', () => {
        grid();
        const headers = screen.getAllByRole('columnheader').map((h) => h.textContent);
        expect(headers).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
        expect(screen.getAllByRole('gridcell')).toHaveLength(42);
        expect(screen.getAllByRole('row')).toHaveLength(7);
        expect(screen.getByRole('grid', { name: 'March 2026' })).toBeInTheDocument();
    });

    it('renders one chip per item and respects the cap with "+N more"', () => {
        const items = Array.from({ length: 5 }, (_, i) => item(`w${i}`, i + 1));
        const { container } = grid({ items: itemsByDay(items, WINDOW) });
        const cell = container.querySelector('[data-ymd="2026-03-03"]')!;
        expect(cell.querySelectorAll('[data-item-id]')).toHaveLength(3);
        expect(cell.textContent).toMatch(/\+2 more/);
        expect(cell.getAttribute('aria-label')).toMatch(/5 items due/);
    });

    it('marks today with aria-current and data-today', () => {
        const { container } = grid();
        const today = container.querySelector('[data-today="true"]');
        expect(today?.getAttribute('data-ymd')).toBe('2026-03-04');
        expect(today?.getAttribute('aria-current')).toBe('date');
    });

    it('selects a day by a click anywhere in its cell, not by a chip, which opens the item', () => {
        const onSelectDate = jest.fn();
        const onOpenItem = jest.fn();
        const { container } = grid({ onSelectDate, onOpenItem, items: itemsByDay([item('w1', 1)], WINDOW) });
        fireEvent.click(container.querySelector('[data-ymd="2026-03-10"]')!);
        expect(onSelectDate).toHaveBeenCalledWith('2026-03-10');
        onSelectDate.mockReset();
        fireEvent.click(screen.getByRole('button', { name: /WEB-1 Item 1/ }));
        expect(onSelectDate).not.toHaveBeenCalled();
        expect(onOpenItem).toHaveBeenCalledWith('w1');
    });

    it('keeps one cell tabbable and moves it with the arrow, Home and End keys; Enter selects', () => {
        const onSelectDate = jest.fn();
        const { container } = grid({ onSelectDate });
        const tabbable = () => [...container.querySelectorAll('[role="gridcell"][tabindex="0"]')].map((c) => c.getAttribute('data-ymd'));
        expect(tabbable()).toEqual(['2026-03-04']);
        const today = container.querySelector<HTMLElement>('[data-ymd="2026-03-04"]')!;
        today.focus();
        fireEvent.keyDown(today, { key: 'ArrowRight' });
        expect(document.activeElement?.getAttribute('data-ymd')).toBe('2026-03-05');
        fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
        expect(document.activeElement?.getAttribute('data-ymd')).toBe('2026-03-12');
        fireEvent.keyDown(document.activeElement!, { key: 'Home' });
        expect(document.activeElement?.getAttribute('data-ymd')).toBe('2026-03-09');
        fireEvent.keyDown(document.activeElement!, { key: 'End' });
        expect(document.activeElement?.getAttribute('data-ymd')).toBe('2026-03-15');
        expect(tabbable()).toEqual(['2026-03-15']);
        fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
        expect(onSelectDate).toHaveBeenCalledWith('2026-03-15');
    });

    it('shows the cursor only when the grid selects days (a read-only grid has none)', () => {
        const { container, unmount } = grid({ onSelectDate: () => undefined });
        expect(container.querySelector('[data-ymd="2026-03-10"]')?.className).toContain('cursor-pointer');
        unmount();
        const { container: readOnly } = grid();
        expect(readOnly.querySelector('[data-ymd="2026-03-10"]')?.className).not.toContain('cursor-pointer');
    });

    it('offers "Move to date…" beside a movable chip only', () => {
        const onMoveRequest = jest.fn();
        const { container } = grid({ items: itemsByDay([item('w1', 1), item('w2', 2)], WINDOW), movable: new Set(['w1']), onMoveRequest });
        expect(screen.queryByRole('button', { name: 'Move WEB-2 to date…' })).toBeNull();
        expect(container.querySelector('[data-item-id="w1"]')!.getAttribute('data-movable')).toBe('true');
        expect(container.querySelector('[data-item-id="w2"]')!.hasAttribute('data-movable')).toBe(false);
        fireEvent.click(screen.getByRole('button', { name: 'Move WEB-1 to date…' }));
        expect(onMoveRequest).toHaveBeenCalledWith('w1');
    });
});

// ─── The view ───────────────────────────────────────────────────────────

const CALENDAR: CalendarResponse = {
    ...WINDOW,
    asOf: '2026-03-04',
    items: [
        item('w1', 1, { startDate: '2026-03-02', dueDate: '2026-03-03' }),
        item('w2', 2, { dueDate: '2026-03-05', version: 7 }),
        item('w3', 3, { dueDate: '2026-03-03', stateCategory: 'DONE' }),
    ],
    noDueDate: 37,
    cycles: [{ id: 'cy1', teamId: TEAM, number: 12, name: null, startsOn: '2026-03-02', endsOn: '2026-03-15' }],
    milestones: [{ id: 'ms1', projectId: PROJECT, name: 'Beta', dueDate: '2026-03-20' }],
    projects: [{ id: PROJECT, name: 'Website', keyPrefix: 'WEB', dueDate: '2026-03-31', archived: false }],
    calendar: { id: 'cal-1', teamId: TEAM, timeZone: 'UTC', workingWeekdays: [1, 2, 3, 4, 5], holidays: ['2026-03-03'] },
    omitted: [],
    truncated: [],
};

function tlRow(id: string, n: number, over: Partial<TimelineRow> = {}): TimelineRow {
    return {
        id,
        key: `WEB-${n}`,
        title: `Item ${n}`,
        projectId: PROJECT,
        teamId: TEAM,
        typeId: 'type-1',
        stateCategory: 'UNSTARTED',
        assigneeId: null,
        parentId: null,
        sortKey: `a${n}`,
        startDate: null,
        dueDate: null,
        actualStart: null,
        actualFinish: null,
        milestoneId: null,
        calendarId: 'cal-1',
        version: 4,
        context: false,
        ...over,
    };
}

const TIMELINE_DATA: TimelineData = {
    asOf: '2026-03-04',
    rows: [tlRow('w1', 1, { startDate: '2026-03-02', dueDate: '2026-03-03' }), tlRow('w2', 2, { startDate: '2026-03-04', dueDate: '2026-03-05', version: 7 })],
    edges: [{ id: 'rel1', fromId: 'w1', toId: 'w2' }],
    calendars: [{ id: 'cal-1', teamId: TEAM, timeZone: 'UTC', workingWeekdays: [1, 2, 3, 4, 5], holidays: [] }],
    milestones: [],
    projects: [{ id: PROJECT, name: 'Website', keyPrefix: 'WEB', dueDate: null, archived: false }],
    hiddenDependencies: 0,
    omittedContextRows: 0,
};
// The route's answer: the read alone; the browser computes the schedule (decision 418).
const TIMELINE = TIMELINE_DATA;

const onOpen = jest.fn();
beforeEach(() => onOpen.mockReset());

function Harness({ canEdit = true }: { canEdit?: boolean }) {
    const [settings, setSettings] = useState<CalendarSettings>(DEFAULT_CALENDAR_SETTINGS);
    return <CalendarView filters={{ projectId: PROJECT }} settings={settings} onSettingsChange={setSettings} onOpen={onOpen} canEdit={canEdit} initialMonth={MONTH} />;
}

async function pickDay(triggerId: string, day: RegExp) {
    fireEvent.click(document.getElementById(triggerId)!);
    fireEvent.click(await screen.findByRole('button', { name: day }));
}

describe('the calendar view', () => {
    it('reads the grid window with the list filters and draws items, markers, bands and shading', async () => {
        const { calls } = installFetch({ 'GET /work-items/calendar': { body: CALENDAR } });
        const { container } = renderTimeline(<Harness />);
        const view = await screen.findByTestId('pm-calendar-view');
        await within(view).findByRole('button', { name: /WEB-1 Item 1/ });
        const read = calls.find((c) => c.path === '/work-items/calendar')!;
        expect(Object.fromEntries(read.search)).toEqual({ projectId: PROJECT, from: '2026-02-23', to: '2026-04-05' });
        expect(screen.getByRole('heading', { name: 'March 2026', level: 2 })).toBeInTheDocument();
        // The summary line counts what is shown and what has no due date.
        expect(screen.getByTestId('pm-calendar-summary').textContent).toBe('3 items due in these weeks · 37 items have no due date');
        // A closed item is struck through; a holiday and a weekend are shaded and said.
        const done = screen.getByRole('button', { name: /WEB-3 Item 3, Done/ });
        expect(done.className).toContain('line-through');
        const holiday = container.querySelector('[data-ymd="2026-03-03"]')!;
        expect(holiday.getAttribute('data-day-kind')).toBe('holiday');
        expect(holiday.getAttribute('aria-label')).toMatch(/2 items due, Cycle 12, holiday$/);
        expect(container.querySelector('[data-ymd="2026-03-07"]')!.getAttribute('data-day-kind')).toBe('nonWorking');
        // Diamonds link to the milestone and the project.
        expect(screen.getByRole('link', { name: 'milestone Beta due' })).toHaveAttribute('href', '/t/acme/pm/projects/WEB/milestones/ms1');
        expect(screen.getByRole('link', { name: 'project Website due' })).toHaveAttribute('href', '/t/acme/pm/projects/WEB');
        // The cycle band starts on its first day and on each week's first day.
        expect(container.querySelector('[data-ymd="2026-03-02"] [data-cycle-band="cy1"]')!.textContent).toBe('Cycle 12');
        expect(container.querySelector('[data-ymd="2026-03-09"] [data-cycle-band="cy1"]')!.textContent).toBe('Cycle 12');
        expect(container.querySelector('[data-ymd="2026-03-10"] [data-cycle-band="cy1"]')!.textContent?.trim()).toBe('');
        expect(await axe(document.body)).toHaveNoViolations();
    });

    it('says that a month is being read, and no day of it that nothing is due', async () => {
        let answer: () => void = () => undefined;
        const read = new Promise<void>((resolve) => (answer = resolve));
        const { calls } = installFetch({ 'GET /work-items/calendar': { body: CALENDAR } });
        const now = globalThis.fetch;
        globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
            await read;
            return now(...args);
        }) as typeof fetch;
        const { container } = renderTimeline(<Harness />);
        expect(screen.getByRole('status')).toHaveTextContent('Loading the calendar…');
        const days = () => [...container.querySelectorAll('[role="gridcell"]')].map((el) => el.getAttribute('aria-label')!);
        expect(days()).toHaveLength(42);
        expect(days().filter((label) => label.includes('nothing due'))).toEqual([]);
        // A day picked meanwhile opens no empty table.
        fireEvent.click(container.querySelector('[data-ymd="2026-03-10"]')!);
        expect(screen.queryByTestId('pm-calendar-day-panel')).toBeNull();
        expect(await axe(container)).toHaveNoViolations();
        await act(async () => answer());
        expect(await screen.findByTestId('pm-calendar-summary')).toBeInTheDocument();
        expect(screen.queryByTestId('pm-calendar-loading')).toBeNull();
        expect(days().filter((label) => label.includes('nothing due')).length).toBeGreaterThan(30);
        expect(calls.filter((c) => c.path === '/work-items/calendar')).toHaveLength(1);
    });

    it('switches cycle bands and markers off, and moves between months', async () => {
        const { calls } = installFetch({ 'GET /work-items/calendar': { body: CALENDAR } });
        const { container } = renderTimeline(<Harness />);
        await screen.findByRole('button', { name: /WEB-1 Item 1/ });
        fireEvent.click(screen.getByRole('switch', { name: 'Cycles' }));
        fireEvent.click(screen.getByRole('switch', { name: 'Milestones and due dates' }));
        expect(container.querySelector('[data-cycle-band]')).toBeNull();
        expect(screen.queryByRole('link', { name: 'milestone Beta due' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Next month' }));
        await waitFor(() => expect(calls.some((c) => c.search.get('from') === '2026-03-30' && c.search.get('to') === '2026-05-10')).toBe(true));
        expect(screen.getByRole('heading', { name: 'April 2026', level: 2 })).toBeInTheDocument();
    });

    it('names what the caller may not see, and asks to narrow a window over the limit', async () => {
        installFetch({ 'GET /work-items/calendar': { body: { ...CALENDAR, omitted: ['cycles'], truncated: ['milestones'] } } });
        const { unmount } = renderTimeline(<Harness />);
        expect(await screen.findByText(/Cycles are not shown: you cannot see cycles/)).toBeInTheDocument();
        expect(screen.getByText(/Not every milestone is shown/)).toBeInTheDocument();
        unmount();
        installFetch({ 'GET /work-items/calendar': { status: 422, body: { error: { code: 'CALENDAR_TOO_LARGE', message: 'Too many', details: { reason: 'CALENDAR_TOO_LARGE', count: 2311, limit: 2000 } } } } });
        renderTimeline(<Harness />);
        expect((await screen.findByTestId('pm-calendar-too-large')).textContent).toBe('Narrow the filter: 2311 items are due in these weeks, and a calendar shows at most 2000.');
    });

    it('opens the day panel, a table of the day, from a cell by keyboard', async () => {
        installFetch({ 'GET /work-items/calendar': { body: CALENDAR } });
        const { container } = renderTimeline(<Harness />);
        await screen.findByRole('button', { name: /WEB-1 Item 1/ });
        const cell = container.querySelector<HTMLElement>('[data-ymd="2026-03-03"]')!;
        fireEvent.keyDown(cell, { key: 'Enter' });
        const panel = await screen.findByTestId('pm-calendar-day-panel');
        expect(within(panel).getByRole('heading', { name: 'Due 3 March 2026' })).toBeInTheDocument();
        const table = within(panel).getByTestId('pm-calendar-day-table');
        expect(within(table).getByText('Item 1')).toBeInTheDocument();
        expect(within(table).getByText('Item 3')).toBeInTheDocument();
        // A done item cannot be moved; an open one can.
        expect(within(table).getByRole('button', { name: 'Move WEB-1 to another date' })).toBeInTheDocument();
        expect(within(table).queryByRole('button', { name: 'Move WEB-3 to another date' })).toBeNull();
        fireEvent.click(within(table).getByText('Item 3'));
        expect(onOpen).toHaveBeenCalledWith('w3');
        // The shared DataTable's row-click chevron column has an empty header (a mirrored primitive): excused as every table test does.
        expect(await axe(document.body, { rules: { 'empty-table-header': { enabled: false } } })).toHaveNoViolations();
    });

    it('"Move to date…" opens Change dates with the due date and start moved alike, previews over the project timeline, and sends the PATCH with If-Match', async () => {
        const saved = (listRow(1, { id: 'w1', startDate: '2026-03-09', dueDate: '2026-03-10', version: 5 }));
        const { calls } = installFetch({
            'GET /work-items/calendar': { body: CALENDAR },
            'GET /work-items/timeline': { body: encodeTimeline(TIMELINE) },
            'PATCH /work-items/w1': { body: saved },
        });
        const { container } = renderTimeline(<Harness />);
        await screen.findByRole('button', { name: /WEB-1 Item 1/ });
        fireEvent.click(screen.getByRole('button', { name: 'Move WEB-1 to date…' }));
        expect(screen.getAllByRole('heading', { name: 'Move WEB-1 to another date' }).length).toBeGreaterThan(0);
        await pickDay('pm-calendar-move-date', /^Tuesday, March 10th, 2026/);
        fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
        const dialog = await screen.findByTestId('pm-change-dates-dialog');
        // The project's timeline is the preview's data.
        const tl = calls.find((c) => c.path === '/work-items/timeline')!;
        expect(Object.fromEntries(tl.search)).toEqual({ projectId: PROJECT });
        // Due 3 → 10 March, start 2 → 9 March: seven days each.
        expect(document.getElementById('pm-change-dates-due')!.textContent).toMatch(/10/);
        expect(document.getElementById('pm-change-dates-start')!.textContent).toMatch(/9/);
        expect(within(dialog).getByRole('checkbox', { name: 'Also move the 1 item it pushes later' })).not.toBeChecked();
        expect(await axe(document.body)).toHaveNoViolations();
        fireEvent.click(screen.getByRole('button', { name: 'Change dates' }));
        await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
        const patch = calls.find((c) => c.method === 'PATCH')!;
        expect(patch.body).toEqual({ startDate: '2026-03-09', dueDate: '2026-03-10' });
        expect(patch.ifMatch).toBe('"4"');
        // The chip moves to its new day in the cached calendar.
        await waitFor(() => expect(container.querySelector('[data-ymd="2026-03-10"] [data-item-id="w1"]')).not.toBeNull());
        expect(container.querySelector('[data-ymd="2026-03-03"] [data-item-id="w1"]')).toBeNull();
    });

    it('refuses a parent whose dates follow its sub-items with a sentence, offering the item', async () => {
        const data: TimelineData = { ...TIMELINE_DATA, rows: [...TIMELINE_DATA.rows, tlRow('w9', 9, { parentId: 'w1', startDate: '2026-03-02', dueDate: '2026-03-03' })] };
        installFetch({ 'GET /work-items/calendar': { body: CALENDAR }, 'GET /work-items/timeline': { body: encodeTimeline(data) } });
        const { container } = renderTimeline(<Harness />);
        await screen.findByRole('button', { name: /WEB-1 Item 1/ });
        // The keyboard path from the day panel: Enter on the day, then "Move to date…" in its row.
        fireEvent.keyDown(container.querySelector<HTMLElement>('[data-ymd="2026-03-03"]')!, { key: 'Enter' });
        fireEvent.click(await screen.findByRole('button', { name: 'Move WEB-1 to another date' }));
        await pickDay('pm-calendar-move-date', /^Tuesday, March 10th, 2026/);
        fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
        expect((await screen.findByTestId('pm-change-dates-status')).textContent).toBe('The dates of WEB-1 follow its sub-items: change theirs.');
        fireEvent.click(screen.getByRole('button', { name: 'Open the item' }));
        expect(onOpen).toHaveBeenCalledWith('w1');
    });

    it('a project too large to preview is said, never changed without a preview', async () => {
        const { calls } = installFetch({
            'GET /work-items/calendar': { body: CALENDAR },
            'GET /work-items/timeline': { status: 422, body: { error: { code: 'TIMELINE_TOO_LARGE', message: 'Too many', details: { reason: 'TIMELINE_TOO_LARGE', count: 7214, limit: 5000, what: 'items' } } } },
        });
        const { container } = renderTimeline(<Harness />);
        await screen.findByRole('button', { name: /WEB-1 Item 1/ });
        // The keyboard path from the day panel: Enter on the day, then "Move to date…" in its row.
        fireEvent.keyDown(container.querySelector<HTMLElement>('[data-ymd="2026-03-03"]')!, { key: 'Enter' });
        fireEvent.click(await screen.findByRole('button', { name: 'Move WEB-1 to another date' }));
        await pickDay('pm-calendar-move-date', /^Tuesday, March 10th, 2026/);
        fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
        expect((await screen.findByTestId('pm-change-dates-status')).textContent).toMatch(/7214 items, more than the 5000 a preview reads/);
        expect(calls.some((c) => c.method !== 'GET')).toBe(false);
    });

    it('offers a caller who does not edit work items no move', async () => {
        installFetch({ 'GET /work-items/calendar': { body: CALENDAR } });
        const { container } = renderTimeline(<Harness canEdit={false} />);
        await screen.findByRole('button', { name: /WEB-1 Item 1/ });
        expect(screen.queryByRole('button', { name: /to date…$/ })).toBeNull();
        expect(container.querySelector('[data-movable]')).toBeNull();
        fireEvent.keyDown(container.querySelector<HTMLElement>('[data-ymd="2026-03-03"]')!, { key: 'Enter' });
        const panel = await screen.findByTestId('pm-calendar-day-panel');
        expect(within(panel).queryByRole('button', { name: /to another date/ })).toBeNull();
    });
});

describe('the calendar as a layout of the work-item pages', () => {
    const page = (viewKey: string) => (
        <WorkItemsView scope={{ projectId: PROJECT, teamId: TEAM }} title="Website" viewKey={viewKey} savedViews={{ savePersonal: true, saveShared: false, moderate: false }} serverFilters={{}} />
    );
    const ROUTES = {
        'GET /work-items/calendar': { body: CALENDAR },
        'GET /work-items': { body: { items: [listRow(9)], pageInfo: { hasNextPage: false } } },
        'GET /views': { body: { views: [], truncated: false } },
    };
    beforeEach(() => window.localStorage.clear());

    it('a page that remembers the calendar reads it and never the list; switching to the list reads the list', async () => {
        window.localStorage.setItem('inflect:pm:work-items:layout:project:web', JSON.stringify('calendar'));
        const { calls } = installFetch(ROUTES);
        renderTimeline(page('project:web'));
        await screen.findByTestId('pm-calendar-summary');
        expect(calls.find((c) => c.path === '/work-items/calendar')?.search.get('projectId')).toBe(PROJECT);
        expect(calls.some((c) => c.path === '/work-items')).toBe(false);
        fireEvent.click(screen.getByRole('radio', { name: 'List' }));
        await screen.findByText('Item 9');
        expect(screen.queryByTestId('pm-calendar-view')).toBeNull();
    });

    it('saves the calendar as a view, with its settings', async () => {
        const { calls } = installFetch(ROUTES);
        renderTimeline(page('project:web'));
        await screen.findByText('Item 9');
        fireEvent.click(screen.getByRole('radio', { name: 'Calendar' }));
        fireEvent.click(await screen.findByRole('switch', { name: 'Cycles' }));
        fireEvent.click(document.getElementById('pm-save-view-btn')!);
        fireEvent.change(await screen.findByRole('textbox', { name: /Name/ }), { target: { value: 'Month' } });
        await act(async () => {
            fireEvent.click(document.getElementById('pm-saved-view-submit')!);
        });
        const post = calls.find((c) => c.method === 'POST' && c.path === '/views');
        expect(post?.body).toMatchObject({ name: 'Month', layout: 'CALENDAR', config: { calendar: { showCycles: false, showMilestones: true } } });
    });
});
