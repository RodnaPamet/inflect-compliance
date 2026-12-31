/**
 * The timeline: the schedule table shows the engine's numbers
 * (decision 203) with no axe violations; the Chart / Table toggle; the
 * summary line and the critical path; a scope over 5,000 items says so and
 * draws nothing; relations to hidden items are counted; the chart renders
 * the widget with the module's critical bars and links marked, every editing path shut and no request to the vendor's CDN; a
 * page that remembers the layout reads the timeline and never the list, and
 * saves it as a view with its settings.
 *
 * Islestone module A15; Islestone's `timeline.test.tsx`, same licensor.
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

import { WorkItemsView } from '@/components/pm/work-items/WorkItemsView';
import { TimelineView } from '@/components/pm/work-items/timeline/TimelineView';
import { DEFAULT_TIMELINE_SETTINGS, type TimelineMode, type TimelineSettings } from '@/components/pm/work-items/timeline/timeline-settings';
import type { TimelineData, TimelineRow } from '@/lib/pm/work-items/timeline';
import { encodeTimeline } from '@/lib/pm/work-items/timeline-wire';

import { installFetch, PROJECT, renderTimeline, row, TEAM } from '../helpers/pm-timeline-harness';

function item(id: string, n: number, over: Partial<TimelineRow> = {}): TimelineRow {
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
        calendarId: 'cal-ws',
        version: 1,
        context: false,
        ...over,
    };
}

const DATA: TimelineData = {
    asOf: '2026-03-02',
    rows: [
        item('w1', 1, { startDate: '2026-03-02', dueDate: '2026-03-03' }),
        item('w2', 2, { startDate: '2026-03-04', dueDate: '2026-03-13' }),
        item('w3', 3, { startDate: '2026-03-02', dueDate: '2026-03-02' }),
        item('w4', 4),
    ],
    edges: [{ id: 'rel1', fromId: 'w1', toId: 'w2' }],
    calendars: [{ id: 'cal-ws', teamId: null, timeZone: 'UTC', workingWeekdays: [1, 2, 3, 4, 5], holidays: [] }],
    milestones: [],
    projects: [{ id: PROJECT, name: 'Website', keyPrefix: 'WEB', dueDate: '2026-03-10', archived: false }],
    hiddenDependencies: 2,
    omittedContextRows: 0,
};
// The route's answer: the read alone; the browser computes the schedule (decision 418).
const RESPONSE = DATA;
const ROUTE = 'GET /work-items/timeline';

function Harness({ initialMode = 'table' as TimelineMode, initial = DEFAULT_TIMELINE_SETTINGS }: { initialMode?: TimelineMode; initial?: TimelineSettings }) {
    const [mode, setMode] = useState<TimelineMode>(initialMode);
    const [settings, setSettings] = useState<TimelineSettings>(initial);
    return (
        <TimelineView
            filters={{ projectId: PROJECT }}
            scopeProjectId={PROJECT}
            settings={settings}
            onSettingsChange={setSettings}
            mode={mode}
            onModeChange={setMode}
            onOpen={onOpen}
        />
    );
}
const onOpen = jest.fn();

beforeEach(() => onOpen.mockReset());

describe('the schedule table (decision 203)', () => {
    it("shows the same rows with the engine's numbers, the critical path and conflicts, with no axe violations", async () => {
        const { calls } = installFetch({ [ROUTE]: { body: encodeTimeline(RESPONSE) } });
        const { container } = renderTimeline(<Harness />);
        const table = await screen.findByTestId('pm-timeline-schedule-table');
        await within(table).findByText('Item 2');
        expect(calls.find((c) => c.path === '/work-items/timeline')?.search.get('projectId')).toBe(PROJECT);
        const rowOf = (title: string) => within(table).getByText(title).closest('tr')!;
        // WEB-1 blocks WEB-2, which runs past the project's due date: the chain is critical and late.
        expect(within(rowOf('Item 1')).getByText('Critical')).toBeInTheDocument();
        expect(within(rowOf('Item 2')).getByText(/Late by \d+ days?/)).toBeInTheDocument();
        expect(within(rowOf('Item 2')).getByText("Misses the project's due date")).toBeInTheDocument();
        expect(within(rowOf('Item 3')).queryByText('Critical')).toBeNull();
        expect(within(rowOf('Item 3')).getByText(/days of float/)).toBeInTheDocument();
        // The summary line and the notice for relations to hidden items.
        const summary = screen.getByTestId('pm-timeline-summary');
        expect(summary).toHaveTextContent('Finishes on');
        expect(summary).toHaveTextContent('2 items on the critical path');
        expect(summary).toHaveTextContent('Due');
        expect(summary).toHaveTextContent(/late by 3 days/);
        expect(screen.getByText('2 dependencies to items you cannot see are not shown.')).toBeInTheDocument();
        // The shared table's row-chevron column has an empty header by design (the mirrored DataTable; every list's test skips the rule).
        expect(await axe(container, { rules: { 'empty-table-header': { enabled: false } } })).toHaveNoViolations();
    });

    it('opens the item a row names, and the critical path switched off marks nothing', async () => {
        installFetch({ [ROUTE]: { body: encodeTimeline(RESPONSE) } });
        renderTimeline(<Harness />);
        const table = await screen.findByTestId('pm-timeline-schedule-table');
        fireEvent.click(await within(table).findByText('Item 1'));
        expect(onOpen).toHaveBeenCalledWith('w1');
        fireEvent.click(screen.getByRole('switch', { name: 'Critical path' }));
        await waitFor(() => expect(within(table).queryByText('Critical')).toBeNull());
        expect(screen.getByTestId('pm-timeline-summary')).not.toHaveTextContent('critical path');
    });

    it('says "Add dates to see the critical path" rather than inventing one', async () => {
        const undated: TimelineData = { ...DATA, rows: [item('w4', 4)], edges: [], hiddenDependencies: 0, projects: [{ ...DATA.projects[0]!, dueDate: null }] };
        installFetch({ [ROUTE]: { body: encodeTimeline(undated) } });
        renderTimeline(<Harness />);
        expect(await screen.findByText('Add dates to see the critical path.')).toBeInTheDocument();
    });

    it('a scope over 5,000 items asks to narrow the filter and draws nothing', async () => {
        installFetch({
            [ROUTE]: { status: 422, body: { error: { code: 'TIMELINE_TOO_LARGE', message: 'too large', details: { reason: 'TIMELINE_TOO_LARGE', count: 7214, limit: 5000, what: 'items' } } } },
        });
        renderTimeline(<Harness />);
        expect(await screen.findByTestId('pm-timeline-too-large')).toHaveTextContent('Narrow the filter: 7214 items match, and a timeline shows at most 5000.');
        expect(screen.queryByTestId('pm-timeline-schedule-table')).toBeNull();
    });
});

describe('the timeline as a layout of the work-item pages', () => {
    const page = (viewKey: string) => (
        <WorkItemsView scope={{ projectId: PROJECT, teamId: TEAM }} title="Website" viewKey={viewKey} savedViews={{ savePersonal: true, saveShared: false, moderate: false }} serverFilters={{}} />
    );
    const ROUTES = { [ROUTE]: { body: encodeTimeline(RESPONSE) }, 'GET /work-items': { body: { items: [row(9)], pageInfo: { hasNextPage: false } } }, 'GET /views': { body: { views: [], truncated: false } } };
    beforeEach(() => window.localStorage.clear());

    it('a page that remembers the timeline reads it and never the list; switching to the list reads the list', async () => {
        window.localStorage.setItem('inflect:pm:work-items:layout:project:web', JSON.stringify('timeline'));
        window.localStorage.setItem('inflect:pm:work-items:timeline-mode', JSON.stringify('table'));
        const { calls } = installFetch(ROUTES);
        renderTimeline(page('project:web'));
        const table = await screen.findByTestId('pm-timeline-schedule-table');
        await within(table).findByText('Item 2');
        // The page's reader edits work items, so a row offers the change.
        expect(within(table).getByRole('button', { name: 'Change dates for WEB-1' })).toBeInTheDocument();
        expect(calls.find((c) => c.path === '/work-items/timeline')?.search.get('projectId')).toBe(PROJECT);
        expect(calls.some((c) => c.path === '/work-items')).toBe(false);
        fireEvent.click(screen.getByRole('radio', { name: 'List' }));
        await screen.findByText('Item 9');
        expect(screen.queryByTestId('pm-timeline-view')).toBeNull();
        expect(calls.some((c) => c.path === '/work-items')).toBe(true);
    });

    it("saves the timeline as a view, with its settings", async () => {
        window.localStorage.setItem('inflect:pm:work-items:timeline-mode', JSON.stringify('table'));
        const { calls } = installFetch(ROUTES);
        renderTimeline(page('project:web'));
        await screen.findByText('Item 9');
        fireEvent.click(screen.getByRole('radio', { name: 'Timeline' }));
        await screen.findByTestId('pm-timeline-schedule-table');
        fireEvent.click(await screen.findByRole('switch', { name: 'Critical path' }));
        fireEvent.click(document.getElementById('pm-save-view-btn')!);
        fireEvent.change(await screen.findByRole('textbox', { name: /Name/ }), { target: { value: 'Plan' } });
        await act(async () => {
            fireEvent.click(document.getElementById('pm-saved-view-submit')!);
        });
        const post = calls.find((c) => c.method === 'POST' && c.path === '/views');
        expect(post?.body).toMatchObject({ name: 'Plan', layout: 'TIMELINE', config: { timeline: { zoom: 'week', showCriticalPath: false, showNoDates: true } } });
    });
});

describe('the chart (the widget, read-only)', () => {
    // jsdom has no canvas; the widget measures text with one. A 2D context
    // whose every method is a no-op (and measureText a fixed width).
    const original = HTMLCanvasElement.prototype.getContext;
    const originalToDataURL = HTMLCanvasElement.prototype.toDataURL;
    const SIZES = { clientWidth: 1600, clientHeight: 900, offsetWidth: 1600, offsetHeight: 900 };
    const saved: Record<string, PropertyDescriptor | undefined> = {};
    let savedObserver: typeof ResizeObserver;
    beforeAll(() => {
        const ctx2d = new Proxy({} as Record<string, unknown>, {
            get: (target, prop) => (prop in target ? target[prop as string] : prop === 'measureText' ? (t: string) => ({ width: t.length * 7 }) : () => undefined),
            set: (target, prop, value) => {
                target[prop as string] = value;
                return true;
            },
        });
        HTMLCanvasElement.prototype.getContext = (() => ctx2d) as unknown as typeof HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.toDataURL = () => 'data:,';
        // jsdom lays nothing out: give every element a size, and a ResizeObserver
        // that reports once, so the widget's virtual window holds the rows.
        for (const [prop, value] of Object.entries(SIZES)) {
            saved[prop] = Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop);
            Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, get: () => value });
        }
        savedObserver = window.ResizeObserver;
        window.ResizeObserver = class {
            constructor(private cb: ResizeObserverCallback) {}
            observe(target: Element) {
                // A real observer reports after layout, never inside the render that observes.
                queueMicrotask(() => this.cb([{ target, contentRect: { width: SIZES.clientWidth, height: SIZES.clientHeight } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver));
            }
            unobserve() {}
            disconnect() {}
        } as unknown as typeof ResizeObserver;
    });
    afterAll(() => {
        HTMLCanvasElement.prototype.getContext = original;
        HTMLCanvasElement.prototype.toDataURL = originalToDataURL;
        for (const [prop, desc] of Object.entries(saved)) {
            if (desc) Object.defineProperty(HTMLElement.prototype, prop, desc);
            else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[prop];
        }
        window.ResizeObserver = savedObserver;
    });

    it('renders the widget with critical bars, the critical links marked and the "No dates" list, and switches to the table', async () => {
        installFetch({ [ROUTE]: { body: encodeTimeline(RESPONSE) } });
        const { container } = renderTimeline(<Harness initialMode="chart" initial={{ ...DEFAULT_TIMELINE_SETTINGS, zoom: 'day' }} />);
        const region = await screen.findByRole('region', { name: 'Timeline chart' });
        expect(region).toHaveAccessibleDescription(/schedule table shows the same rows/);
        // The adapter loads through next/dynamic.
        await waitFor(() => expect(container.querySelector('.pm-timeline')).not.toBeNull());
        // The critical relation's link is marked, by the attribute the stylesheet colours; no style is injected.
        await waitFor(() => expect(container.querySelector('[data-link-id=":rel1"]')).toHaveAttribute('data-critical'));
        expect(container.querySelector('style')).toBeNull();
        const critical = [...container.querySelectorAll('.pm-timeline-bar[data-critical="true"]')].map((b) => b.textContent);
        expect(critical).toEqual(expect.arrayContaining(['Item 1', 'Item 2']));
        expect(critical).not.toContain('Item 3');
        // No editor, toolbar or menu, and nothing from the vendor's CDN.
        expect(container.querySelector('.wx-editor, .wx-toolbar, .wx-menu')).toBeNull();
        expect(document.querySelector('link[href*="cdn.svar.dev"]')).toBeNull();
        // Choosing a bar opens the item; a double click opens no editor (show-editor is refused).
        const bar = [...container.querySelectorAll('.pm-timeline-bar')].find((b) => b.textContent === 'Item 1')!;
        fireEvent.mouseDown(bar);
        fireEvent.mouseUp(bar);
        fireEvent.click(bar);
        fireEvent.dblClick(bar);
        await waitFor(() => expect(onOpen).toHaveBeenCalledWith('w1'));
        expect(container.querySelector('.wx-editor, .wx-sidearea, [role="dialog"]')).toBeNull();
        // The undated item is listed beside the chart.
        expect(within(screen.getByTestId('pm-timeline-no-dates')).getByText('Item 4')).toBeInTheDocument();
        await act(async () => {
            fireEvent.click(screen.getByRole('radio', { name: 'Table' }));
        });
        expect(await screen.findByTestId('pm-timeline-schedule-table')).toBeInTheDocument();
    });

    it("counts the rows of the chart's list from 1 over all of them, and gives a list with sub-items its levels (patches/@svar-ui+react-grid)", async () => {
        // The list also holds the project's own due date, as its first row.
        const gridOf = async (rows: TimelineRow[]) => {
            installFetch({ [ROUTE]: { body: encodeTimeline({ ...RESPONSE, rows, edges: [] }) } });
            const { container, unmount } = renderTimeline(<Harness initialMode="chart" />);
            await waitFor(() => expect(container.querySelectorAll('.wx-table-box [role="row"][data-id]')).toHaveLength(rows.length + 1));
            const table = container.querySelector('.wx-table-box')!;
            const read = {
                role: table.getAttribute('role'),
                rowCount: table.getAttribute('aria-rowcount'),
                rows: [...table.querySelectorAll('[role="row"][data-id]')].map((r) => [r.getAttribute('aria-rowindex'), r.getAttribute('aria-level')]),
            };
            unmount();
            return read;
        };
        const w1 = item('w1', 1, { startDate: '2026-03-02', dueDate: '2026-03-03' });
        const parent = item('w5', 5, { startDate: '2026-03-04', dueDate: '2026-03-06' });
        const child = item('w6', 6, { parentId: 'w5', startDate: '2026-03-05', dueDate: '2026-03-06' });
        expect(await gridOf([w1, parent])).toEqual({ role: 'grid', rowCount: '3', rows: [['1', null], ['2', null], ['3', null]] });
        expect(await gridOf([w1, parent, child])).toEqual({ role: 'treegrid', rowCount: '4', rows: [['1', '1'], ['2', '1'], ['3', '1'], ['4', '2']] });
    });

    it('says of a parent with dates of its own that its sub-items have none (#6736)', async () => {
        const rows = [item('w1', 1, { startDate: '2026-03-02', dueDate: '2026-03-03' }), item('w5', 5, { startDate: '2026-03-04', dueDate: '2026-03-05' }), item('w6', 6, { parentId: 'w5' })];
        installFetch({ [ROUTE]: { body: encodeTimeline({ ...RESPONSE, rows, edges: [] }) } });
        renderTimeline(<Harness initialMode="chart" />);
        const list = within(await screen.findByTestId('pm-timeline-no-dates'));
        expect(await list.findByRole('button', { name: 'WEB-5 Item 5 Its sub-items have no dates' })).toBeInTheDocument();
        expect(list.getByRole('button', { name: 'WEB-6 Item 6' })).toBeInTheDocument();
    });
});
