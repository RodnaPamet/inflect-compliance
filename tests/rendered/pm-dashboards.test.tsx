/**
 * The PM module's dashboards in the browser (Islestone module A23d;
 * Islestone's `tests/rendered/dashboards.test.tsx`, sub-phase 3.6d, same
 * licensor; its owner decisions 326 to 328), over the real reads and writes
 * (only `fetch` and the charts' size are stand-ins):
 *
 *   - edit mode only on the server's `viewer.change`; "Add widget" sends the
 *     whole list with the dashboard's version as `If-Match`, below every
 *     widget there is; neither state nor due date is offered as a scope;
 *   - a widget's removal through the undo toast: Undo sends nothing, the
 *     window's close sends the list without it, and an earlier write's answer
 *     never brings it back;
 *   - a widget is moved and resized without a drag (#6905): one write when it
 *     is put down, and the button is the shared grid's;
 *   - a version conflict shows the server's layout and says so; another
 *     refusal is shown in the dialog and puts the page back;
 *   - "Customise" and "Duplicate" save personal copies and open them in edit
 *     mode; a dashboard one may not change offers neither Edit nor Delete;
 *   - what a widget is over: a cycle's window, a team without one, a stored
 *     form that cannot be read, a unit the teams no longer share, a forecast;
 *   - a dashboard that cannot be found says so; the page in Bulgarian; no axe
 *     violations in edit mode.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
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
const mockPush = jest.fn();
const mockReplace = jest.fn();
jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: mockPush, replace: mockReplace, prefetch: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn() }),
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

import { SavedDashboardPage } from '@/components/pm/analytics/dashboard/DashboardPages';
import { DashboardView } from '@/components/pm/analytics/dashboard/DashboardView';
import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';
import type { DashboardData, DashboardWidgetData } from '@/lib/pm/analytics/dashboard';
import { DEFAULT_DASHBOARD } from '@/lib/pm/analytics/default-dashboard';
import type { CountsResponse, FlowResponse } from '@/lib/pm/analytics/types';

import { CONFIG, installFetch, renderTimeline, TEAM } from '../helpers/pm-timeline-harness';

const TODAY = '2026-11-27';
const PAGE = { affordances: { createPersonal: true, createShared: true }, today: TODAY, timeZone: 'UTC' };
const frame = { from: '2026-09-05', to: TODAY, asOf: TODAY, timeZone: 'UTC', calendarTeamId: null, setAside: [] };
const counts: CountsResponse = { ...frame, open: 5, started: 2, doneInWindow: 9, createdInWindow: 4 };

const openWork: DashboardWidgetData = {
    id: 'w-counts',
    type: 'COUNTS',
    title: 'Open work',
    shape: { type: 'COUNTS', config: { scope: { filters: { projectId: ['proj-1'] } }, window: { kind: 'weeks', weeks: 12 } } },
    position: { x: 0, y: 0 },
    size: { w: 12, h: 3 },
};
const cycleWidget: DashboardWidgetData = { ...openWork, id: 'w-cycle', title: 'This cycle', shape: { type: 'COUNTS', config: { scope: { filters: {} }, window: { kind: 'cycle', teamId: TEAM } } } };

function dashboard(over: Partial<DashboardData> = {}): DashboardData {
    return {
        id: 'd1',
        name: 'Team health',
        visibility: 'PERSONAL',
        version: 3,
        mine: true,
        createdByFormerMember: false,
        updatedAt: '2026-11-27T08:00:00.000Z',
        widgets: [openWork],
        viewer: { change: true, delete: true, share: true },
        ...over,
    };
}

const ROUTES = {
    'GET /members': { body: [] },
    'GET /views': { body: { views: [], truncated: false } },
    'GET /dashboards': { body: { dashboards: [], truncated: false, default: DEFAULT_DASHBOARD } },
    'GET /analytics/counts': { body: counts },
};
const WIDGETS = 'PUT /dashboards/d1/widgets';
const region = (name: string) => screen.findByRole('region', { name });
const puts = (calls: ReturnType<typeof installFetch>['calls']) => calls.filter((c) => c.method === 'PUT');
/** The widgets a layout write sent, by id. */
const sentIds = (call: { body: unknown } | undefined) => (call?.body as { widgets: Array<{ id: string }> }).widgets.map((w) => w.id);

beforeEach(() => {
    mockLocale = 'en';
    mockPush.mockReset();
    mockReplace.mockReset();
    __resetPendingUndoToastsForTest();
    window.localStorage.clear();
});
afterEach(() => __resetPendingUndoToastsForTest());

describe('a dashboard', () => {
    it('adds a widget in edit mode, sending the whole list with the version as If-Match, and has no axe violations', async () => {
        const { calls } = installFetch({
            ...ROUTES,
            [WIDGETS]: (request) => ({ body: dashboard({ version: 4, widgets: [openWork, { ...(request.body as { widgets: DashboardWidgetData[] }).widgets[1]!, id: 'w-new', shape: null }] }) }),
        });
        const { container } = renderTimeline(<DashboardView dashboard={dashboard()} {...PAGE} />);
        const widget = await region('Open work');
        expect(within(widget).getByText('Last 12 weeks, 1 filter')).toBeInTheDocument();
        expect(await within(widget).findByTestId('pm-analytics-count-done')).toHaveTextContent('9');
        // The read is the widget's own scope and window.
        const read = calls.find((c) => c.path === '/analytics/counts')!;
        expect(read.search.toString()).toBe('projectId=proj-1&from=2026-09-05&to=2026-11-27');

        fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
        expect(screen.getByRole('button', { name: 'Settings of Open work' })).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();

        fireEvent.click(screen.getByRole('button', { name: 'Add widget' }));
        const picker = await screen.findByTestId('pm-widget-picker');
        fireEvent.click(within(picker).getByRole('radio', { name: '4 weeks' }));
        fireEvent.click(within(picker).getByRole('radio', { name: 'Day' }));
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add widget' }));
        await waitFor(() => expect(puts(calls)).toHaveLength(1));
        expect(puts(calls)[0]!.ifMatch).toBe('"3"');
        const [kept, added] = (puts(calls)[0]!.body as { widgets: Array<Record<string, unknown>> }).widgets;
        expect(kept).toEqual(expect.objectContaining({ id: 'w-counts', type: 'COUNTS' }));
        // Below every widget there is.
        expect(added).toEqual(expect.objectContaining({ type: 'THROUGHPUT', config: { scope: { filters: {} }, window: { kind: 'weeks', weeks: 4 }, bin: 'day' }, position: { x: 0, y: 3 } }));
        await waitFor(() => expect(screen.queryByTestId('pm-widget-picker')).toBeNull());
    });

    it("offers the list's filters as a widget's scope, without state and due date", async () => {
        installFetch(ROUTES);
        renderTimeline(<DashboardView dashboard={dashboard()} {...PAGE} startEditing />);
        fireEvent.click(await screen.findByRole('button', { name: 'Settings of Open work' }));
        const picker = await screen.findByTestId('pm-widget-picker');
        const trigger = picker.querySelector<HTMLElement>('[data-filter-trigger]')!;
        // The widget's own filter is there to change.
        expect(trigger).toHaveTextContent('Filter1');
        fireEvent.click(trigger);
        const offered = (await screen.findAllByRole('option')).map((o) => o.textContent);
        expect(offered.filter((label) => label === 'Assignee')).toHaveLength(1);
        expect(offered.filter((label) => ['State', 'Status', 'Due', 'Category'].includes(label ?? ''))).toEqual([]);
    });

    it('removes a widget through the undo toast: Undo sends nothing; the window closing sends the list without it', async () => {
        const first = installFetch(ROUTES);
        renderTimeline(<DashboardView dashboard={dashboard()} {...PAGE} startEditing />);
        fireEvent.click(await screen.findByRole('button', { name: 'Remove Open work' }));
        expect(screen.queryByRole('region', { name: 'Open work' })).toBeNull();
        fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
        expect(await region('Open work')).toBeInTheDocument();
        expect(puts(first.calls)).toEqual([]);

        jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick', 'setImmediate'] });
        try {
            const { calls } = installFetch({ ...ROUTES, [WIDGETS]: { body: dashboard({ version: 4, widgets: [] }) } });
            fireEvent.click(screen.getByRole('button', { name: 'Remove Open work' }));
            expect(puts(calls)).toEqual([]);
            await act(async () => {
                await jest.advanceTimersByTimeAsync(5_100);
            });
            expect(puts(calls).map((c) => [c.ifMatch, c.body])).toEqual([['"3"', { widgets: [] }]]);
        } finally {
            jest.useRealTimers();
        }
    });

    it('moves and resizes a widget by keyboard, sending the whole list once when it is put down (#6905)', async () => {
        const { calls } = installFetch({
            ...ROUTES,
            [WIDGETS]: (request) => ({ body: dashboard({ version: 4, widgets: [openWork, cycleWidget].map((w, i) => ({ ...w, ...(request.body as { widgets: DashboardWidgetData[] }).widgets[i], shape: w.shape })) }) }),
        });
        renderTimeline(<DashboardView dashboard={dashboard({ widgets: [openWork, { ...cycleWidget, position: { x: 0, y: 3 } }] })} {...PAGE} startEditing />);
        const button = await screen.findByRole('button', { name: 'Move or resize Open work' });
        button.focus();
        fireEvent.click(button);
        const putDown = screen.getByRole('button', { name: 'Put down Open work' });
        expect(putDown).toHaveFocus();
        fireEvent.keyDown(putDown, { key: 'ArrowDown' });
        fireEvent.keyDown(putDown, { key: 'ArrowLeft', shiftKey: true });
        expect(screen.getByRole('status', { name: 'Moves on the dashboard' })).toHaveTextContent('Resizing Open work. 11 columns wide, 3 rows high.');
        expect(puts(calls)).toEqual([]);
        fireEvent.click(putDown);
        await waitFor(() => expect(puts(calls)).toHaveLength(1));
        expect(puts(calls)[0]!.ifMatch).toBe('"3"');
        const placed = (call: { body: unknown }) => (call.body as { widgets: DashboardWidgetData[] }).widgets.map((w) => [w.id, w.position, w.size]);
        expect(placed(puts(calls)[0]!)).toEqual([
            ['w-counts', { x: 0, y: 3 }, { w: 11, h: 3 }],
            ['w-cycle', { x: 0, y: 0 }, { w: 12, h: 3 }],
        ]);
        // The button is the widget's own still, and the server's answer brings no second write.
        expect(screen.getByRole('button', { name: 'Move or resize Open work' })).toHaveFocus();
        await act(async () => undefined);
        expect(puts(calls)).toHaveLength(1);
    });

    it('sends a widget placed while a removal waited with the Undo of that removal', async () => {
        const { calls } = installFetch({
            ...ROUTES,
            [WIDGETS]: (request) => ({ body: dashboard({ version: 4, widgets: [openWork, cycleWidget].map((w, i) => ({ ...w, ...(request.body as { widgets: DashboardWidgetData[] }).widgets[i], shape: w.shape })) }) }),
        });
        renderTimeline(<DashboardView dashboard={dashboard({ widgets: [openWork, { ...cycleWidget, position: { x: 0, y: 3 } }] })} {...PAGE} startEditing />);
        fireEvent.click(await screen.findByRole('button', { name: /^Remove (?!Open work)/ }));
        fireEvent.click(await screen.findByRole('button', { name: 'Move or resize Open work' }));
        const putDown = screen.getByRole('button', { name: 'Put down Open work' });
        fireEvent.keyDown(putDown, { key: 'ArrowLeft', shiftKey: true });
        fireEvent.click(putDown);
        await act(async () => undefined);
        expect(puts(calls)).toEqual([]);
        fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
        await waitFor(() => expect(puts(calls)).toHaveLength(1));
        expect((puts(calls)[0]!.body as { widgets: DashboardWidgetData[] }).widgets.map((w) => [w.id, w.size.w])).toEqual([
            ['w-counts', 11],
            ['w-cycle', 12],
        ]);
    });

    it('sends a removed widget with the page that is left while its toast is open (#6731)', async () => {
        installFetch({ ...ROUTES, [WIDGETS]: { body: dashboard({ version: 4, widgets: [] }) } });
        renderTimeline(<DashboardView dashboard={dashboard()} {...PAGE} startEditing />);
        fireEvent.click(await screen.findByRole('button', { name: 'Remove Open work' }));
        await screen.findByRole('button', { name: 'Undo' });
        const send = jest.spyOn(globalThis, 'fetch');
        window.dispatchEvent(new Event('pagehide'));
        // By now, in the same turn: a page that is gone has no later one.
        expect(send.mock.calls.map(([url, init]) => [String(url).endsWith('/dashboards/d1/widgets'), init?.method, init?.keepalive])).toEqual([[true, 'PUT', true]]);
        send.mockRestore();
        await act(async () => undefined);
    });

    it('ends editing with Done and leaves the editing address, so a reload shows the dashboard', async () => {
        installFetch(ROUTES);
        renderTimeline(<DashboardView dashboard={dashboard({ widgets: [] })} {...PAGE} startEditing />);
        expect(await screen.findByText('Choose Add widget.')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Done' }));
        expect(mockReplace).toHaveBeenCalledWith('/t/acme/pm/analytics/dashboards/d1', { scroll: false });
        expect(screen.getByText('Choose Edit, then Add widget.')).toBeInTheDocument();
    });

    it("shows the server's layout and says so when the dashboard changed elsewhere", async () => {
        const theirs = dashboard({ version: 7, widgets: [{ ...openWork, id: 'w-other', title: 'Their figures' }] });
        installFetch({ ...ROUTES, [WIDGETS]: { status: 409, body: { error: { code: 'CONFLICT', message: 'Changed', details: { reason: 'VERSION_CONFLICT', version: 7, dashboard: theirs } } } } });
        renderTimeline(<DashboardView dashboard={dashboard()} {...PAGE} startEditing />);
        fireEvent.click(await screen.findByRole('button', { name: 'Settings of Open work' }));
        const picker = await screen.findByTestId('pm-widget-picker');
        fireEvent.change(within(picker).getByRole('textbox', { name: 'Title' }), { target: { value: 'Renamed' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        // The dialog says so and keeps the person's text; closed, the page shows the server's layout.
        expect(await within(picker).findByRole('alert')).toHaveTextContent('This dashboard was changed by someone else; it shows their version now.');
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(await region('Their figures')).toBeInTheDocument();
        expect(screen.queryByRole('region', { name: 'Open work' })).toBeNull();
    });

    it("shows another refusal's own sentence in the dialog, and the page keeps what the server holds", async () => {
        const { calls } = installFetch({ ...ROUTES, [WIDGETS]: { status: 400, body: { error: { code: 'BAD_REQUEST', message: 'A filter names a project that is gone.', details: { reason: 'WIDGET_INVALID' } } } } });
        renderTimeline(<DashboardView dashboard={dashboard()} {...PAGE} startEditing />);
        fireEvent.click(await screen.findByRole('button', { name: 'Settings of Open work' }));
        const picker = await screen.findByTestId('pm-widget-picker');
        fireEvent.change(within(picker).getByRole('textbox', { name: 'Title' }), { target: { value: 'Renamed' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        expect(await within(picker).findByRole('alert')).toHaveTextContent('A filter names a project that is gone.');
        expect(sentIds(puts(calls)[0])).toEqual(['w-counts']);
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(await region('Open work')).toBeInTheDocument();
        expect(screen.queryByRole('region', { name: 'Renamed' })).toBeNull();
    });

    it('offers neither Edit nor Delete on a dashboard the reader may not change, and Duplicate saves a personal copy', async () => {
        const { calls } = installFetch({ ...ROUTES, 'POST /dashboards': { status: 201, body: dashboard({ id: 'd-copy', name: 'Team health (copy)' }) } });
        renderTimeline(
            <DashboardView dashboard={dashboard({ visibility: 'SHARED', mine: false, viewer: { change: false, delete: false, share: false } })} {...PAGE} affordances={{ createPersonal: true, createShared: false }} />,
        );
        await region('Open work');
        expect(screen.getByText(/^A shared dashboard\. Each widget shows only the work you can see/)).toBeInTheDocument();
        expect(['Edit', 'Delete dashboard'].filter((name) => screen.queryByRole('button', { name }))).toEqual([]);
        fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }));
        await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/t/acme/pm/analytics/dashboards/d-copy?edit=1'));
        // A copy's widgets are new ones: none carries the id it was copied from.
        const { id: _id, ...copied } = { ...openWork, config: openWork.shape!.config };
        void _id;
        expect(calls.find((c) => c.method === 'POST')!.body).toEqual({
            name: 'Team health (copy)',
            visibility: 'PERSONAL',
            widgets: [{ type: copied.type, config: copied.config, title: copied.title, position: copied.position, size: copied.size }],
        });
    });

    it("lets a module Admin delete another person's shared dashboard without changing it", async () => {
        installFetch(ROUTES);
        renderTimeline(<DashboardView dashboard={dashboard({ visibility: 'SHARED', mine: false, viewer: { change: false, delete: true, share: true } })} {...PAGE} />);
        await region('Open work');
        expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Delete dashboard' }));
        expect(mockPush).toHaveBeenCalledWith('/t/acme/pm/analytics');
        expect(await screen.findByText('Deleted Team health')).toBeInTheDocument();
    });

    it('renames and shares on the version read', async () => {
        const { calls } = installFetch({ ...ROUTES, 'PATCH /dashboards/d1': { body: dashboard({ version: 4, name: 'Delivery', visibility: 'SHARED' }) } });
        renderTimeline(<DashboardView dashboard={dashboard()} {...PAGE} startEditing />);
        fireEvent.click(await screen.findByRole('button', { name: 'Rename and share' }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.change(within(dialog).getByRole('textbox', { name: /^Name/ }), { target: { value: 'Delivery' } });
        fireEvent.click(within(dialog).getByRole('radio', { name: 'Everyone who sees analytics' }));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH').map((c) => [c.ifMatch, c.body])).toEqual([['"3"', { name: 'Delivery', visibility: 'SHARED' }]]));
    });
});

describe('what a widget is over', () => {
    it('says a widget saved in an unreadable form cannot be read, and that a team has no current cycle', async () => {
        installFetch(ROUTES);
        const unreadable: DashboardWidgetData = { ...openWork, id: 'w-old', title: null, type: 'BURN_UP', shape: null };
        renderTimeline(<DashboardView dashboard={dashboard({ widgets: [unreadable, cycleWidget] })} {...PAGE} />);
        expect(within(await region('Burn-up')).getByText(/saved in a form this version cannot read/)).toBeInTheDocument();
        expect(within(await region('This cycle')).getByText('Core has no current cycle')).toBeInTheDocument();
    });

    it("reads a cycle's window as the team's current cycle up to today", async () => {
        const { calls } = installFetch(ROUTES);
        const config = { ...CONFIG, cycles: [{ id: 'c1', teamId: TEAM, number: 4, name: null, startsOn: '2026-11-16', endsOn: '2026-11-29', status: 'current' as const }] };
        renderTimeline(
            <WorkConfigProvider config={config} affordances={{ create: false, edit: false, assign: false, comment: false, delete: false, manageCustomFields: false }}>
                <DashboardView dashboard={dashboard({ widgets: [cycleWidget] })} {...PAGE} />
            </WorkConfigProvider>,
        );
        expect(await screen.findByText('Current cycle of Core, all the work you can see')).toBeInTheDocument();
        await waitFor(() => expect(calls.filter((c) => c.path === '/analytics/counts').map((c) => c.search.toString())).toEqual(['from=2026-11-16&to=2026-11-27']));
    });

    it('counts a burn-up in items, and says so, when the teams no longer share the stored unit', async () => {
        const flow: FlowResponse = { ...frame, resolution: 'day', items: 3, days: [{ date: TODAY, backlog: 0, unstarted: 1, started: 1, done: 1 }], burnUp: { measure: 'items', measures: ['items'], points: [{ date: TODAY, scope: 3, started: 2, completed: 1 }] } };
        const { calls } = installFetch({ ...ROUTES, 'GET /analytics/flow': { body: flow } });
        const points: DashboardWidgetData = { ...openWork, id: 'w-points', title: 'Points', type: 'BURN_UP', shape: { type: 'BURN_UP', config: { scope: { filters: {} }, window: { kind: 'weeks', weeks: 12 }, measure: 'points' } } };
        renderTimeline(<DashboardView dashboard={dashboard({ widgets: [points] })} {...PAGE} />);
        expect(await screen.findByText('The teams in scope no longer all estimate in the chosen unit; the chart counts items.')).toBeInTheDocument();
        expect(within(await region('Points')).getByRole('rowheader', { name: TODAY })).toBeInTheDocument();
        expect(calls.filter((c) => c.path === '/analytics/flow').map((c) => c.search.get('measure'))).toEqual([null]);
    });

    it('forecasts with the stored choices, over its scope', async () => {
        const { calls } = installFetch({ ...ROUTES, 'GET /analytics/forecast': { status: 500, body: {} } });
        const forecast: DashboardWidgetData = { ...openWork, id: 'w-forecast', title: null, type: 'FORECAST', shape: { type: 'FORECAST', config: { scope: { filters: { projectId: ['proj-1'] } }, historyWeeks: 26, share: 50 } } };
        renderTimeline(<DashboardView dashboard={dashboard({ widgets: [forecast] })} {...PAGE} />);
        const widget = await region('Forecast');
        expect(within(widget).getByText('Open items, 1 filter')).toBeInTheDocument();
        await waitFor(() => expect(calls.filter((c) => c.path === '/analytics/forecast').map((c) => c.search.toString())[0]).toBe('projectId=proj-1&historyWeeks=26&share=50&record=0'));
    });
});

describe('the default dashboard', () => {
    it('saves a personal copy with Customise and opens it in edit mode', async () => {
        const { calls } = installFetch({ ...ROUTES, 'POST /dashboards': { status: 201, body: dashboard({ id: 'd-mine', name: 'My dashboard', widgets: DEFAULT_DASHBOARD.widgets }) } });
        renderTimeline(<DashboardView dashboard={null} {...PAGE} />);
        expect(screen.getByRole('heading', { level: 1, name: 'Analytics' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Customise' }));
        await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/t/acme/pm/analytics/dashboards/d-mine?edit=1'));
        const post = calls.find((c) => c.method === 'POST')!.body as { name: string; visibility: string; widgets: Array<{ type: string }> };
        expect([post.name, post.visibility]).toEqual(['My dashboard', 'PERSONAL']);
        expect(post.widgets.map((w) => w.type)).toEqual(['COUNTS', 'THROUGHPUT', 'CYCLE_TIME', 'LEAD_TIME', 'CUMULATIVE_FLOW', 'BURN_UP', 'TIME_WAITING']);
    });

    it('offers neither Customise nor a new one to a reader who may keep no dashboard', () => {
        installFetch(ROUTES);
        renderTimeline(<DashboardView dashboard={null} {...PAGE} affordances={{ createPersonal: false, createShared: false }} />);
        expect(['Customise', 'New dashboard'].filter((name) => screen.queryByRole('button', { name }))).toEqual([]);
    });
});

describe("a dashboard's page", () => {
    it('says a dashboard cannot be found, as for another person\'s personal one', async () => {
        installFetch(ROUTES);
        renderTimeline(<SavedDashboardPage id="d-gone" startEditing={false} back={{ smart: true }} {...PAGE} />);
        expect(await screen.findByRole('heading', { level: 1, name: 'Dashboard not found' })).toBeInTheDocument();
        expect(screen.getByText("This dashboard does not exist, or it is someone else's personal dashboard.")).toBeInTheDocument();
    });

    it('reads in Bulgarian', async () => {
        mockLocale = 'bg';
        installFetch({ ...ROUTES, 'GET /dashboards/d1': { body: dashboard() } });
        const { container } = renderTimeline(<SavedDashboardPage id="d1" startEditing back={{ smart: true }} {...PAGE} />);
        expect(within(await region('Open work')).getByText('Последните 12 седмици, 1 филтър')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Добави уиджет' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Премахни Open work' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Премести или преоразмери Open work' })).toBeInTheDocument();
        // No sentence fell back to its key.
        expect(container.textContent!.match(/modules\.pm\.\S+/g)).toBeNull();
    });
});
