/**
 * The PM module's time in the browser (Islestone module A19d; Islestone's
 * `tests/rendered/time-tracking.test.tsx`, sub-phase 3.4b, same licensor, its
 * owner decisions 260 to 267 and 277), with the copy of both languages, over
 * the real reads and writes (only `fetch` is a stand-in):
 *
 *   - the item's Time panel: time spent beside an hours estimate, "Add time"
 *     sent as minutes, a delete that leaves the list at once and is sent when
 *     the undo window closes, nothing offered where the server says so, and a
 *     timer started and stopped;
 *   - My time's week: a real grid with a roving tabindex and labelled cells,
 *     an empty cell adding time, one entry changed with `If-Match`, several
 *     listed in a sheet, a week moved without showing the last one's time;
 *   - the module's timer bar: the item, the count on the server's clock, Stop,
 *     and nothing asked for a person who records no time.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { toast, Toaster } from 'sonner';
import { SWRConfig } from 'swr';

/** The copy of either language: `next-intl` is ESM, which jest cannot parse. These messages use only `{name}`. */
let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => {
    const messages = { en: jest.requireActual('../../messages/en.json'), bg: jest.requireActual('../../messages/bg.json') } as Record<string, unknown>;
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    return {
        useLocale: () => mockLocale,
        useTranslations: (ns: string) => {
            const id = `${mockLocale}:${ns}`;
            const hit = cache.get(id);
            if (hit) return hit;
            const root = messages[mockLocale];
            const t = (key: string, params: Record<string, unknown> = {}) => {
                const v = `${ns}.${key}`.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), root);
                return typeof v === 'string' ? v.replace(/\{(\w+)\}/g, (block, name: string) => (name in params ? String(params[name]) : block)) : key;
            };
            cache.set(id, t);
            return t;
        },
    };
});
const mockReplace = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: mockReplace, refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/pm/time',
    useSearchParams: () => new URLSearchParams(),
}));

import { MyTimeView } from '@/components/pm/time/MyTimeView';
import { TimePanel } from '@/components/pm/time/TimePanel';
import { TimerBar } from '@/components/pm/time/TimerBar';
import { __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import type { TimeEntryData, TimeEntryItem, TimeWeekData, WorkItemTimeData } from '@/lib/pm/time/entries';
import type { TimesheetWeekData } from '@/lib/pm/time/timesheets';
import { addDays, weekDays } from '@/lib/pm/time/week';
import { TenantProvider } from '@/lib/tenant-context-provider';
import { bindDateLocale } from '@inflect/ui/lib/format-date';

interface Call {
    method: string;
    path: string;
    body: unknown;
    ifMatch: string | null;
}
type Answer = { status?: number; body: unknown };
type Routes = Record<string, Answer | ((call: Call) => Answer)>;

/** Answer `METHOD /path` under the workspace's API, with or without its query; anything else fails the test's read as a 500. */
function installFetch(routes: Routes): Call[] {
    const calls: Call[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).replace(/^.*\/api\/t\/acme/, '');
        const call: Call = {
            method: init?.method ?? 'GET',
            path,
            body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
            ifMatch: new Headers(init?.headers).get('If-Match'),
        };
        calls.push(call);
        const route = routes[`${call.method} ${path}`] ?? routes[`${call.method} ${path.split('?')[0]}`] ?? { status: 500, body: { error: { code: 'NO_ROUTE', message: `no route ${call.method} ${path}` } } };
        const { status = 200, body } = typeof route === 'function' ? route(call) : route;
        const text = JSON.stringify(body);
        return { ok: status < 400, status, url: path, headers: new Headers(), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
    return calls;
}
const sent = (calls: Call[], method: string) => calls.filter((c) => c.method === method);

function renderPm(ui: React.ReactElement, pmRole: 'MEMBER' | 'VIEWER' = 'MEMBER') {
    const moduleRoles = { PM: pmRole };
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <TenantProvider
                value={{
                    userId: 'u-ana',
                    tenantId: 't-1',
                    tenantSlug: 'acme',
                    tenantName: 'Acme',
                    role: 'EDITOR',
                    membershipRole: 'EDITOR',
                    permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: true },
                    appPermissions: withModuleRoles(getPermissionsForRole('EDITOR'), moduleRoles as never),
                    modules: { processCanvas: false, pm: true },
                }}
            >
                {ui}
                <Toaster />
            </TenantProvider>
        </SWRConfig>,
    );
}

const VISIBLE: TimeEntryItem = { kind: 'visible', id: 'w-1', key: 'TME-1', title: 'Write the brief', projectId: 'p-1', closed: false, billableByDefault: false };
const entry = (over: Partial<TimeEntryData> = {}): TimeEntryData => ({
    id: 'te-1',
    userId: 'u-ana',
    workItemId: 'w-1',
    projectId: 'p-1',
    workDate: '2026-11-24',
    minutes: 90,
    source: 'MANUAL',
    billable: false,
    description: null,
    version: 1,
    createdAt: '2026-11-24T10:00:00.000Z',
    updatedAt: '2026-11-24T10:00:00.000Z',
    ...over,
});
const itemTime = (over: Partial<WorkItemTimeData> = {}): WorkItemTimeData => ({
    workItemId: 'w-1',
    totalMinutes: 130,
    ownMinutes: 90,
    entries: [
        { ...entry({ id: 'te-2', userId: 'u-bob', minutes: 40, workDate: '2026-11-25', description: 'Reviewed the copy' }), personName: 'Bob' },
        { ...entry(), personName: 'Ana' },
    ],
    pageInfo: { hasNextPage: false },
    billableByDefault: false,
    viewer: { track: true, viewAll: true },
    ...over,
});
const MONDAY = '2026-11-23';
const weekOf = (entries: TimeWeekData['entries'], weekStart = MONDAY): TimeWeekData => ({
    userId: 'u-ana',
    weekStart,
    entries,
    dayTotals: weekDays(weekStart).map((date) => ({ date, minutes: entries.filter((e) => e.workDate === date).reduce((s, e) => s + (e.minutes ?? 0), 0) })),
    totalMinutes: entries.reduce((s, e) => s + (e.minutes ?? 0), 0),
    viewer: { edit: true },
});
const NO_TIMER = { 'GET /pm/time-entries/timer': { body: { timer: null } } };
const running = (startedMinutesAgo: number, over: Record<string, unknown> = {}) => {
    const now = Date.parse('2026-11-27T08:00:00.000Z');
    return {
        entry: entry({ id: 'te-run', minutes: null, source: 'TIMER' }),
        timerStartedAt: new Date(now - startedMinutesAgo * 60_000).toISOString(),
        item: VISIBLE,
        serverNow: new Date(now).toISOString(),
        stoppedCounting: false,
        ...over,
    };
};
const refusal = (message: string, reason: string) => ({ status: 409, body: { error: { code: 'CONFLICT', message, details: { reason } } } });

/** A stop refused because the timer's day still holds only `remainingMinutes`. */
const fullDay = (remainingMinutes: number) => ({
    status: 409,
    body: { error: { code: 'CONFLICT', message: remainingMinutes ? `2026-11-27 holds only ${remainingMinutes}m more: a day holds at most 24 hours.` : '2026-11-27 already holds 24 hours of time.', details: { reason: 'DAY_FULL', date: '2026-11-27', remainingMinutes } } },
});

beforeEach(() => {
    mockLocale = 'en';
    bindDateLocale('en');
    mockReplace.mockClear();
    __resetPendingUndoToastsForTest();
    // The toasts are kept outside React: one test's Undo is not another's.
    toast.dismiss();
});

describe("the item's Time panel", () => {
    const panel = (estimateMinutes: number | null = null) => <TimePanel itemId="w-1" itemKey="TME-1" tracks estimateMinutes={estimateMinutes} />;

    it('shows time spent beside an hours estimate and the entries, one\'s own with Change and Delete, with no axe violations', async () => {
        installFetch({ 'GET /pm/work-items/w-1/time': { body: itemTime() }, ...NO_TIMER });
        const { container } = renderPm(panel(480));
        expect(await screen.findByTestId('pm-time-summary')).toHaveTextContent('Time spent 2h 10m · Estimate 8h');
        const rows = screen.getAllByTestId('pm-time-entry');
        expect(rows[0]).toHaveTextContent('Bob25 Nov 202640mReviewed the copy');
        expect(within(rows[0]!).queryByRole('button')).toBeNull();
        expect(within(rows[1]!).getByRole('button', { name: 'Delete the entry of 1h 30m' })).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('reads in Bulgarian', async () => {
        mockLocale = 'bg';
        bindDateLocale('bg');
        installFetch({ 'GET /pm/work-items/w-1/time': { body: itemTime() }, ...NO_TIMER });
        renderPm(panel(480));
        expect(await screen.findByTestId('pm-time-summary')).toHaveTextContent('Отделено време: 2 ч 10 мин · Оценка: 8 ч');
        expect(screen.getAllByTestId('pm-time-entry')[0]).toHaveTextContent('25 ное 2026');
        expect(screen.getByRole('button', { name: 'Стартиране на таймер' })).toBeInTheDocument();
    });

    it('adds time typed as a duration, sent as minutes, and refuses what it cannot read without sending it', async () => {
        const calls = installFetch({ 'GET /pm/work-items/w-1/time': { body: itemTime() }, ...NO_TIMER, 'POST /pm/time-entries': { status: 201, body: entry({ id: 'te-3', minutes: 75 }) } });
        renderPm(panel());
        fireEvent.click(await screen.findByRole('button', { name: 'Add time' }));
        const dialog = await screen.findByRole('dialog');
        const spent = within(dialog).getByRole('textbox', { name: /Time spent/ });
        fireEvent.change(spent, { target: { value: '25h' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        expect(await within(dialog).findByRole('alert')).toHaveTextContent(/between 1 minute and 24 hours/);
        expect(sent(calls, 'POST')).toHaveLength(0);
        fireEvent.change(spent, { target: { value: '1h 15m' } });
        fireEvent.change(within(dialog).getByRole('textbox', { name: 'Description (optional)' }), { target: { value: ' Drafted it ' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(sent(calls, 'POST')).toHaveLength(1));
        const today = new Date();
        expect(sent(calls, 'POST')[0]!.body).toEqual({
            workItemId: 'w-1',
            workDate: `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`,
            minutes: 75,
            billable: false,
            description: 'Drafted it',
        });
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it("keeps the dialog and shows the server's sentence when a day is full", async () => {
        installFetch({ 'GET /pm/work-items/w-1/time': { body: itemTime() }, ...NO_TIMER, 'POST /pm/time-entries': refusal('2026-11-27 already holds 24 hours of time.', 'DAY_FULL') });
        renderPm(panel());
        fireEvent.click(await screen.findByRole('button', { name: 'Add time' }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.change(within(dialog).getByRole('textbox', { name: /Time spent/ }), { target: { value: '45m' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        expect(await within(dialog).findByRole('alert')).toHaveTextContent('already holds 24 hours');
        expect(within(dialog).getByRole('textbox', { name: /Time spent/ })).toHaveValue('45m');
    });

    it('takes a deleted entry out at once and sends the delete only when the undo window closes', async () => {
        const calls = installFetch({ 'GET /pm/work-items/w-1/time': { body: itemTime() }, ...NO_TIMER, 'DELETE /pm/time-entries/te-1': { body: { deleted: true } } });
        renderPm(panel());
        fireEvent.click(await screen.findByRole('button', { name: 'Delete the entry of 1h 30m' }));
        await waitFor(() => expect(screen.getAllByTestId('pm-time-entry')).toHaveLength(1));
        expect(screen.getByTestId('pm-time-summary')).toHaveTextContent('Time spent 40m');
        expect(sent(calls, 'DELETE')).toHaveLength(0);
        fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
        await waitFor(() => expect(screen.getAllByTestId('pm-time-entry')).toHaveLength(2));
        expect(sent(calls, 'DELETE')).toHaveLength(0);
    });

    it("offers nothing to record when the server says so, and shows only one's own time without everyone's", async () => {
        installFetch({ 'GET /pm/work-items/w-1/time': { body: itemTime({ totalMinutes: null, entries: [{ ...entry(), personName: 'Ana' }], viewer: { track: false, viewAll: false } }) }, ...NO_TIMER });
        renderPm(panel());
        expect(await screen.findByTestId('pm-time-summary')).toHaveTextContent('Your time 1h 30m');
        expect(screen.queryByRole('button')).toBeNull();
    });

    it('loads the next page of entries', async () => {
        installFetch({
            ...NO_TIMER,
            'GET /pm/work-items/w-1/time': { body: itemTime({ pageInfo: { hasNextPage: true, nextCursor: 'next' } }) },
            'GET /pm/work-items/w-1/time?cursor=next': { body: itemTime({ entries: [{ ...entry({ id: 'te-old', minutes: 5 }), personName: null }] }) },
        });
        renderPm(panel());
        fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
        await waitFor(() => expect(screen.getAllByTestId('pm-time-entry')).toHaveLength(3));
        expect(screen.getByText('A former member')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    });

    it('starts a timer in the browser\'s zone, shows it on, and says when a stopped one was too short', async () => {
        let on = false;
        const calls = installFetch({
            'GET /pm/work-items/w-1/time': { body: itemTime() },
            'GET /pm/time-entries/timer': () => ({ body: { timer: on ? running(0) : null } }),
            'POST /pm/time-entries/timer': () => {
                on = true;
                return { status: 201, body: running(0) };
            },
            'POST /pm/time-entries/timer/stop': () => {
                on = false;
                return { body: { entry: null, discarded: true } };
            },
        });
        renderPm(panel());
        fireEvent.click(await screen.findByRole('button', { name: 'Start timer' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Stop timer' }));
        expect(sent(calls, 'POST')[0]!.body).toEqual({ workItemId: 'w-1', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
        expect(await screen.findByText('The timer ran under 30 seconds and was discarded.')).toBeInTheDocument();
        expect(await screen.findByRole('button', { name: 'Start timer' })).toBeInTheDocument();
    });
});

describe('My time', () => {
    const view = <MyTimeView affordances={{ track: true, approve: false, view: false }} today="2026-11-27" weekStart={MONDAY} />;
    /** The week's time and its status: approval off, nothing submitted (`pm-timesheets.test.tsx` holds the rest). */
    const weekRoute = (week: TimeWeekData) => {
        const status: TimesheetWeekData = { userId: 'u-ana', weekStart: week.weekStart, approvalRequired: false, timesheet: null, frozen: false, timerOn: false, sums: { minutes: 0, billableMinutes: 0, entries: 0 }, viewer: { submit: false, withdraw: false, edit: true } };
        return { [`GET /pm/time-entries?week=${week.weekStart}`]: { body: week }, [`GET /pm/timesheets/week?week=${week.weekStart}`]: { body: status } };
    };

    it('offers nothing to add in an empty week that can only be read', async () => {
        installFetch(weekRoute({ ...weekOf([]), viewer: { edit: false } }));
        renderPm(view);
        expect(await screen.findByTestId('pm-my-time-empty')).toHaveTextContent(/^No time this week\.$/);
        expect(screen.queryByRole('button', { name: 'Add time' })).toBeNull();
    });

    it('is a labelled grid of items and days with totals, with no axe violations', async () => {
        installFetch(
            weekRoute(
                weekOf([
                    { ...entry(), item: VISIBLE },
                    { ...entry({ id: 'te-2', minutes: 30 }), item: VISIBLE },
                    { ...entry({ id: 'te-3', workItemId: null, workDate: '2026-11-26', minutes: 15 }), item: { kind: 'deleted' } },
                    { ...entry({ id: 'te-run', workDate: '2026-11-27', minutes: null, source: 'TIMER' }), item: VISIBLE },
                ]),
            ),
        );
        const { container } = renderPm(view);
        const grid = await screen.findByRole('grid', { name: 'Your time, 23 – 29 Nov 2026' });
        expect(within(grid).getByRole('gridcell', { name: 'TME-1, Tue, 24 November 2026: 2h' })).toBeInTheDocument();
        expect(within(grid).getByRole('gridcell', { name: 'TME-1, Fri, 27 November 2026: no time, timer on' })).toBeInTheDocument();
        expect(within(grid).getByRole('rowheader', { name: 'Deleted item' })).toBeInTheDocument();
        expect(screen.getByTestId('pm-my-time-week-total')).toHaveTextContent('2h 15m');
        expect(await axe(container)).toHaveNoViolations();
    });

    it('moves between cells with the arrow keys, Home and End', async () => {
        installFetch(weekRoute(weekOf([{ ...entry(), item: VISIBLE }])));
        renderPm(view);
        await screen.findByRole('grid');
        // Today (Friday) is the cell in the tab order.
        const friday = screen.getByTestId('pm-my-time-cell-0-4');
        expect(friday).toHaveAttribute('tabindex', '0');
        friday.focus();
        fireEvent.keyDown(friday, { key: 'ArrowLeft' });
        expect(screen.getByTestId('pm-my-time-cell-0-3')).toHaveFocus();
        fireEvent.keyDown(screen.getByTestId('pm-my-time-cell-0-3'), { key: 'Home' });
        expect(screen.getByTestId('pm-my-time-cell-0-0')).toHaveFocus();
        fireEvent.keyDown(screen.getByTestId('pm-my-time-cell-0-0'), { key: 'End' });
        expect(screen.getByTestId('pm-my-time-cell-0-6')).toHaveFocus();
        expect(screen.getByTestId('pm-my-time-cell-0-6')).toHaveAttribute('tabindex', '0');
        expect(friday).toHaveAttribute('tabindex', '-1');
    });

    it('adds time from an empty cell for its item and day', async () => {
        const calls = installFetch({ ...weekRoute(weekOf([{ ...entry(), item: VISIBLE }])), 'POST /pm/time-entries': { status: 201, body: entry() } });
        renderPm(view);
        await screen.findByRole('grid');
        fireEvent.keyDown(screen.getByTestId('pm-my-time-cell-0-2'), { key: 'Enter' });
        const dialog = await screen.findByRole('dialog', { name: 'Add time on TME-1' });
        fireEvent.change(within(dialog).getByRole('textbox', { name: /Time spent/ }), { target: { value: '45m' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(sent(calls, 'POST')[0]?.body).toMatchObject({ workItemId: 'w-1', workDate: '2026-11-25', minutes: 45 }));
    });

    it('changes a single entry with If-Match, reading its Bulgarian duration back', async () => {
        mockLocale = 'bg';
        bindDateLocale('bg');
        const calls = installFetch({ ...weekRoute(weekOf([{ ...entry({ version: 3 }), item: VISIBLE }])), 'PATCH /pm/time-entries/te-1': { body: entry({ version: 4 }) } });
        renderPm(view);
        await screen.findByRole('grid');
        fireEvent.click(screen.getByTestId('pm-my-time-cell-0-1'));
        const dialog = await screen.findByRole('dialog');
        const spent = within(dialog).getByRole('textbox', { name: /Отделено време/ });
        expect(spent).toHaveValue('1 ч 30 мин');
        fireEvent.change(spent, { target: { value: '2 ч' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Запазване' }));
        await waitFor(() => expect(sent(calls, 'PATCH')[0]).toMatchObject({ path: '/pm/time-entries/te-1', ifMatch: '"3"', body: { minutes: 120, workDate: '2026-11-24' } }));
    });

    it("lists a day's several entries in a sheet, and a deleted item's empty day takes no time", async () => {
        installFetch(weekRoute(weekOf([{ ...entry(), item: VISIBLE }, { ...entry({ id: 'te-2', minutes: 30, description: 'Second' }), item: VISIBLE }, { ...entry({ id: 'te-3', workItemId: null, minutes: 5 }), item: { kind: 'deleted' } }])));
        renderPm(view);
        await screen.findByRole('grid');
        fireEvent.click(screen.getByTestId('pm-my-time-cell-1-0'));
        expect(screen.queryByRole('dialog')).toBeNull();
        fireEvent.click(screen.getByTestId('pm-my-time-cell-0-1'));
        const list = await screen.findByRole('list', { name: 'Entries' });
        expect(within(list).getAllByRole('listitem')).toHaveLength(2);
        fireEvent.click(within(list).getByRole('button', { name: 'Delete the entry of 30m' }));
        await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(1));
    });

    it("moves the week, kept in the address, and never shows the last week's time under the new dates", async () => {
        const next = addDays(MONDAY, 7);
        let release = () => {};
        const gate = new Promise<void>((r) => (release = r));
        installFetch({ ...weekRoute(weekOf([{ ...entry(), item: VISIBLE }])), ...weekRoute(weekOf([], next)) });
        const answer = global.fetch;
        global.fetch = jest.fn(async (...args: Parameters<typeof fetch>) => {
            if (String(args[0]).includes(next)) await gate;
            return answer(...args);
        }) as unknown as typeof fetch;
        renderPm(view);
        await screen.findByRole('grid');
        expect(screen.getByRole('button', { name: 'This week' })).toBeDisabled();
        fireEvent.click(screen.getByRole('button', { name: 'Next week' }));
        expect(mockReplace).toHaveBeenCalledWith(`/t/acme/pm/time?week=${next}`, { scroll: false });
        expect(screen.queryByRole('grid')).toBeNull();
        expect(screen.getByText('Loading your week…')).toBeInTheDocument();
        await act(async () => release());
        expect(await screen.findByTestId('pm-my-time-empty')).toBeInTheDocument();
    });
});

describe("the module's timer bar", () => {
    it('shows the running timer with its item, and stops it', async () => {
        let on = true;
        const calls = installFetch({
            'GET /pm/time-entries/timer': () => ({ body: { timer: on ? running(42) : null } }),
            'POST /pm/time-entries/timer/stop': () => {
                on = false;
                return { body: { entry: entry({ id: 'te-run', minutes: 42 }), discarded: false } };
            },
        });
        const { container } = renderPm(<TimerBar />);
        const bar = await screen.findByRole('group', { name: 'Your timer on TME-1' });
        expect(within(bar).getByRole('link', { name: 'TME-1' })).toHaveAttribute('href', '/t/acme/pm/work-items/TME-1');
        // The count starts from the server's clock, whatever this machine's says.
        expect(bar).toHaveTextContent('0:42');
        expect(await axe(container)).toHaveNoViolations();
        fireEvent.click(within(bar).getByRole('button', { name: 'Stop timer' }));
        await waitFor(() => expect(screen.queryByTestId('pm-timer-bar')).toBeNull());
        expect(sent(calls, 'POST')).toMatchObject([{ path: '/pm/time-entries/timer/stop', body: {} }]);
    });

    it('says when a timer stopped counting, names an item that is gone, and shows a refused stop', async () => {
        installFetch({
            'GET /pm/time-entries/timer': { body: { timer: running(1_200, { stoppedCounting: true, item: { kind: 'deleted' } }) } },
            'POST /pm/time-entries/timer/stop': refusal('2026-11-27 holds only 40m more: a day holds at most 24 hours.', 'DAY_FULL'),
        });
        renderPm(<TimerBar />);
        const bar = await screen.findByTestId('pm-timer-bar');
        expect(bar).toHaveTextContent('Deleted item12:00Stopped counting at 12 hours');
        fireEvent.click(within(bar).getByRole('button', { name: 'Stop timer' }));
        expect(await screen.findByText(/holds only 40m more/)).toBeInTheDocument();
        expect(screen.getByTestId('pm-timer-bar')).toBeInTheDocument();
    });

    it('asks for fewer minutes when the day cannot hold what the timer counted', async () => {
        let on = true;
        const calls = installFetch({
            'GET /pm/time-entries/timer': () => ({ body: { timer: on ? running(90) : null } }),
            'POST /pm/time-entries/timer/stop': (call) => {
                if ((call.body as { minutes?: number }).minutes === undefined) return fullDay(40);
                on = false;
                return { body: { entry: entry({ id: 'te-run', minutes: 40 }), discarded: false } };
            },
        });
        renderPm(<TimerBar />);
        fireEvent.click(await screen.findByRole('button', { name: 'Stop timer' }));
        const dialog = await screen.findByRole('dialog', { name: 'The day is full' });
        expect(dialog).toHaveTextContent('2026-11-27 holds only 40m more');
        const spent = within(dialog).getByRole('textbox', { name: /Time spent/ });
        expect(spent).toHaveValue('40m');
        expect(await axe(dialog)).toHaveNoViolations();
        fireEvent.change(spent, { target: { value: '50m' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Record fewer minutes' }));
        expect(await within(dialog).findByText('Enter between 1 minute and 40m.')).toBeInTheDocument();
        fireEvent.change(spent, { target: { value: '40m' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Record fewer minutes' }));
        await waitFor(() => expect(screen.queryByTestId('pm-timer-bar')).toBeNull());
        expect(sent(calls, 'POST').map((c) => c.body)).toEqual([{}, { minutes: 40 }]);
    });

    it('offers only to discard the timer when the day holds nothing more, and takes that back on Undo', async () => {
        const calls = installFetch({ 'GET /pm/time-entries/timer': { body: { timer: running(90) } }, 'POST /pm/time-entries/timer/stop': fullDay(0) });
        renderPm(<TimerBar />);
        fireEvent.click(await screen.findByRole('button', { name: 'Stop timer' }));
        const dialog = await screen.findByRole('dialog', { name: 'The day is full' });
        expect(within(dialog).queryByRole('textbox')).toBeNull();
        expect(within(dialog).queryByRole('button', { name: 'Record fewer minutes' })).toBeNull();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Discard the timer' }));
        await waitFor(() => expect(screen.queryByTestId('pm-timer-bar')).toBeNull());
        // Held behind the undo toast: nothing is sent, and Undo brings the timer back.
        fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
        expect(await screen.findByTestId('pm-timer-bar')).toBeInTheDocument();
        expect(sent(calls, 'DELETE')).toEqual([]);
    });

    it('reads nothing for a Viewer, who records no time', async () => {
        const calls = installFetch({});
        const { container } = renderPm(<TimerBar />, 'VIEWER');
        await act(async () => {
            await new Promise((r) => setTimeout(r, 20));
        });
        expect(calls).toEqual([]);
        expect(within(container).queryByTestId('pm-timer-bar')).toBeNull();
    });
});
