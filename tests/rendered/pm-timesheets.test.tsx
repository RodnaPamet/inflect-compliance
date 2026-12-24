/**
 * The PM module's timesheets, totals and rates in the browser (Islestone module
 * A20c; Islestone's `tests/rendered/timesheets.test.tsx` and
 * `time-totals.test.tsx`, sub-phases 3.4c and 3.4d, same licensor; its owner
 * decisions 256, 268 to 274), with the copy of both languages, over the real
 * reads and writes (only `fetch` is a stand-in):
 *
 *   - My time's status line: a week submitted, an empty one only after a
 *     question, taken back by its version, returned with the explanation; a
 *     frozen week takes no change; the tabs a person is offered;
 *   - Timesheets: a week opened, approved, returned only with an explanation;
 *   - Time totals: the filter in the query, amounts only where the server
 *     sends them, a refused window saying why;
 *   - rates: an amount typed either way, a rate removed behind the undo toast,
 *     and none of it asked for a person who sees no rates.
 */
import * as React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { Toaster } from 'sonner';
import { SWRConfig } from 'swr';

/** The copy of either language: `next-intl` is ESM, which jest cannot parse. These messages use `{name}`, `{name, number}` and one plural shape. */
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
                if (typeof v !== 'string') return key;
                return v
                    .replace(/\{(\w+), plural, one \{([^}]*)\} other \{([^}]*)\}\}/g, (_, name: string, one: string, other: string) => (params[name] === 1 ? one : other).replace('#', String(params[name])))
                    .replace(/\{(\w+), number\}/g, (_, name: string) => new Intl.NumberFormat(mockLocale).format(Number(params[name])))
                    .replace(/\{(\w+)\}/g, (block, name: string) => (name in params ? String(params[name]) : block));
            };
            cache.set(id, t);
            return t;
        },
    };
});
let mockPathname = '/t/acme/pm/time';
jest.mock('next/navigation', () => {
    const router = { push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() };
    return { useParams: () => ({ tenantSlug: 'acme' }), useRouter: () => router, usePathname: () => mockPathname, useSearchParams: () => new URLSearchParams() };
});

import { TimeTrackingSettings } from '@/components/pm/settings/TimeTrackingSettings';
import { MyTimeView } from '@/components/pm/time/MyTimeView';
import { ProjectTimeDialog } from '@/components/pm/time/ProjectTimeDialog';
import { TimesheetsView } from '@/components/pm/time/TimesheetsView';
import { TimeTotalsView } from '@/components/pm/time/TimeTotalsView';
import { __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import type { TimeEntryData, TimeEntryItem, TimeWeekData } from '@/lib/pm/time/entries';
import type { TimeSettingsData, TimesheetData, TimesheetDetailData, TimesheetListRow, TimesheetWeekData } from '@/lib/pm/time/timesheets';
import type { BillableRateData, BillableRatesData, TimeTotalsData } from '@/lib/pm/time/totals';
import { weekDays } from '@/lib/pm/time/week';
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

/** Answer `METHOD /path` under the workspace's API, with or without its query; anything else is a 500. */
function installFetch(routes: Routes): Call[] {
    const calls: Call[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).replace(/^.*\/api\/t\/acme/, '');
        const call: Call = { method: init?.method ?? 'GET', path, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined, ifMatch: new Headers(init?.headers).get('If-Match') };
        calls.push(call);
        const route = routes[`${call.method} ${path}`] ?? routes[`${call.method} ${path.split('?')[0]}`] ?? { status: 500, body: { error: { code: 'NO_ROUTE', message: `no route ${call.method} ${path}` } } };
        const { status = 200, body } = typeof route === 'function' ? route(call) : route;
        const text = JSON.stringify(body);
        return { ok: status < 400, status, url: path, headers: new Headers(), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
    return calls;
}
const sent = (calls: Call[], method: string) => calls.filter((c) => c.method === method);
const refusal = (message: string, reason: string, status = 409): Answer => ({ status, body: { error: { code: 'REFUSED', message, details: { reason } } } });

function renderPm(ui: React.ReactElement) {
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
                    appPermissions: withModuleRoles(getPermissionsForRole('EDITOR'), { PM: 'ADMIN' } as never),
                    modules: { processCanvas: false, pm: true },
                }}
            >
                {/* As the shell renders a page: its headers are inside the main landmark. */}
                <main>{ui}</main>
                <Toaster />
            </TenantProvider>
        </SWRConfig>,
    );
}

const MONDAY = '2026-11-23';
const ALL = { track: true, approve: true, view: true };
const MEMBERS = { 'GET /pm/members': { body: [{ id: 'u-ana', name: 'Ana', email: null }, { id: 'u-bob', name: 'Bob', email: null }] } };
const VISIBLE: TimeEntryItem = { kind: 'visible', id: 'w-1', key: 'TME-1', title: 'Write the brief', projectId: 'p-1', closed: false, billableByDefault: true };
const entry = (over: Partial<TimeEntryData> = {}): TimeEntryData & { item: TimeEntryItem } => ({
    id: 'te-1',
    userId: 'u-ana',
    workItemId: 'w-1',
    projectId: 'p-1',
    workDate: '2026-11-24',
    minutes: 90,
    source: 'MANUAL',
    billable: true,
    description: 'Drafted the brief',
    version: 1,
    createdAt: '2026-11-24T10:00:00.000Z',
    updatedAt: '2026-11-24T10:00:00.000Z',
    ...over,
    item: VISIBLE,
});
const sheet = (over: Partial<TimesheetData> = {}): TimesheetData => ({
    id: 'ts-1',
    userId: 'u-ana',
    weekStart: MONDAY,
    status: 'SUBMITTED',
    submittedAt: '2026-11-27T12:00:00.000Z',
    decidedAt: null,
    decidedByUserId: null,
    decidedByName: null,
    returnExplanation: null,
    version: 4,
    ...over,
});
const status = (over: Partial<TimesheetWeekData> = {}): TimesheetWeekData => ({
    userId: 'u-ana',
    weekStart: MONDAY,
    approvalRequired: true,
    timesheet: null,
    frozen: false,
    timerOn: false,
    sums: { minutes: 90, billableMinutes: 90, entries: 1 },
    viewer: { submit: true, withdraw: false, edit: true },
    ...over,
});
const week = (entries = [entry()]): TimeWeekData => ({
    userId: 'u-ana',
    weekStart: MONDAY,
    entries,
    dayTotals: weekDays(MONDAY).map((date) => ({ date, minutes: 0 })),
    totalMinutes: 90,
    viewer: { edit: true },
});

beforeEach(() => {
    mockLocale = 'en';
    bindDateLocale('en');
    mockPathname = '/t/acme/pm/time';
});
afterEach(() => __resetPendingUndoToastsForTest());

describe("My time's status line", () => {
    const view = <MyTimeView affordances={ALL} today="2026-11-27" weekStart={MONDAY} />;
    const routes = (s: TimesheetWeekData, w = week()) => ({ 'GET /pm/time-entries': { body: w }, 'GET /pm/timesheets/week': { body: s } });

    it('submits the week shown, and offers the tabs the server names', async () => {
        const calls = installFetch({ ...routes(status()), 'POST /pm/timesheets': { body: status() } });
        const { container } = renderPm(view);
        const line = await screen.findByRole('region', { name: 'Timesheet' });
        expect(line).toHaveTextContent('This week is not submitted.');
        const tabs = screen.getByRole('navigation', { name: 'Time' });
        expect(within(tabs).getAllByRole('link').map((a) => [a.textContent, a.getAttribute('href'), a.getAttribute('aria-current')])).toEqual([
            ['My time', '/t/acme/pm/time', 'page'],
            ['Timesheets', '/t/acme/pm/time/timesheets', null],
            ['Time totals', '/t/acme/pm/time/totals', null],
        ]);
        await screen.findByRole('grid');
        expect(await axe(container)).toHaveNoViolations();
        fireEvent.click(within(line).getByRole('button', { name: 'Submit' }));
        await waitFor(() => expect(sent(calls, 'POST')).toMatchObject([{ path: '/pm/timesheets', body: { week: MONDAY } }]));
    });

    it('asks before an empty week is submitted, and shows a refusal', async () => {
        const calls = installFetch({ ...routes(status({ sums: { minutes: 0, billableMinutes: 0, entries: 0 } }), week([])), 'POST /pm/timesheets': refusal('Stop the timer first.', 'TIMER_ON') });
        renderPm(view);
        fireEvent.click(await screen.findByRole('button', { name: 'Submit' }));
        const ask = await screen.findByRole('dialog');
        expect(ask).toHaveTextContent('This week holds no time. Submit it anyway?');
        expect(sent(calls, 'POST')).toHaveLength(0);
        fireEvent.click(within(ask).getByRole('button', { name: 'Submit' }));
        expect(await screen.findByText('Stop the timer first.')).toBeInTheDocument();
    });

    it('takes a submitted week back by its version, and a frozen week takes no change', async () => {
        const calls = installFetch({ ...routes(status({ timesheet: sheet(), frozen: true, viewer: { submit: false, withdraw: true, edit: false } })), 'POST /pm/timesheets/ts-1/withdraw': { body: sheet({ status: 'WITHDRAWN' }) } });
        renderPm(view);
        await screen.findByRole('grid');
        expect(screen.getByTestId('pm-timesheet-status')).toHaveTextContent('Submitted 27 Nov');
        expect(screen.queryByRole('button', { name: 'Add time' })).toBeNull();
        fireEvent.click(screen.getByTestId('pm-my-time-cell-0-1'));
        expect(screen.queryByRole('dialog')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Take back' }));
        await waitFor(() => expect(sent(calls, 'POST')).toMatchObject([{ path: '/pm/timesheets/ts-1/withdraw', ifMatch: '"4"' }]));
    });

    it('says who returned a week and why, in Bulgarian, and says nothing while approval is off', async () => {
        mockLocale = 'bg';
        bindDateLocale('bg');
        installFetch(routes(status({ timesheet: sheet({ status: 'RETURNED', decidedByName: 'Boris', returnExplanation: 'Сряда липсва' }) })));
        const { unmount } = renderPm(view);
        const line = await screen.findByTestId('pm-timesheet-status');
        expect(line).toHaveTextContent('Върнат от Boris:');
        expect(line).toHaveTextContent('Сряда липсва');
        unmount();
        installFetch(routes(status({ approvalRequired: false, viewer: { submit: false, withdraw: false, edit: true } })));
        renderPm(view);
        await screen.findByRole('grid');
        expect(screen.queryByTestId('pm-timesheet-status')).toBeNull();
    });

    it("starts a new entry as the item's project has it, and leaves billable unsaid for an item still to pick", async () => {
        const calls = installFetch({ ...routes(status()), 'POST /pm/time-entries': { status: 201, body: entry() } });
        renderPm(view);
        await screen.findByRole('grid');
        fireEvent.click(await screen.findByRole('button', { name: 'Add time' }));
        expect(await screen.findByText(/the project's default applies/)).toBeInTheDocument();
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        fireEvent.click(screen.getByTestId('pm-my-time-cell-0-2'));
        const dialog = await screen.findByRole('dialog', { name: 'Add time on TME-1' });
        expect(within(dialog).getByRole('checkbox', { name: 'Billable' })).toBeChecked();
        fireEvent.change(within(dialog).getByRole('textbox', { name: /Time spent/ }), { target: { value: '45m' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(sent(calls, 'POST')[0]?.body).toMatchObject({ minutes: 45, billable: true }));
    });
});

describe('Timesheets', () => {
    const row = (over: Partial<TimesheetListRow> = {}): TimesheetListRow => ({ ...sheet({ userId: 'u-bob' }), personName: 'Bob', sums: { minutes: 90, billableMinutes: 90, entries: 1 }, ...over });
    const detail = (over: Partial<TimesheetDetailData> = {}): TimesheetDetailData => ({
        timesheet: sheet({ userId: 'u-bob' }),
        personName: 'Bob',
        entries: [entry()],
        dayTotals: [],
        sums: { minutes: 90, billableMinutes: 90, entries: 1 },
        viewer: { approve: true, return: true, reopen: false },
        ...over,
    });
    const view = <TimesheetsView affordances={ALL} />;
    const list = (rows: TimesheetListRow[], pageInfo = { hasNextPage: false } as { hasNextPage: boolean; nextCursor?: string }): Answer => ({ body: { rows, pageInfo } });

    beforeEach(() => {
        mockPathname = '/t/acme/pm/time/timesheets';
    });

    it('lists the waiting weeks, opens one and approves it by its version', async () => {
        const calls = installFetch({ 'GET /pm/timesheets?status=SUBMITTED': list([row()]), 'GET /pm/timesheets/ts-1': { body: detail() }, 'POST /pm/timesheets/ts-1/approve': { body: sheet({ status: 'APPROVED' }) } });
        const { container } = renderPm(view);
        fireEvent.click(await screen.findByText('Bob'));
        const opened = await screen.findByTestId('pm-timesheet-detail');
        expect(opened).toHaveTextContent('1h 30m in 1 entry, 1h 30m billable.');
        expect(opened).toHaveTextContent('Drafted the brief');
        expect(within(opened).queryByRole('button', { name: 'Reopen' })).toBeNull();
        expect(await axe(container)).toHaveNoViolations();
        fireEvent.click(within(opened).getByRole('button', { name: 'Approve' }));
        await waitFor(() => expect(sent(calls, 'POST')).toMatchObject([{ path: '/pm/timesheets/ts-1/approve', ifMatch: '"4"' }]));
        await waitFor(() => expect(screen.queryByTestId('pm-timesheet-detail')).toBeNull());
    });

    it('returns a week only with an explanation', async () => {
        const calls = installFetch({ 'GET /pm/timesheets?status=SUBMITTED': list([row()]), 'GET /pm/timesheets/ts-1': { body: detail() }, 'POST /pm/timesheets/ts-1/return': { body: sheet({ status: 'RETURNED' }) } });
        renderPm(view);
        fireEvent.click(await screen.findByText('Bob'));
        fireEvent.click(within(await screen.findByTestId('pm-timesheet-detail')).getByRole('button', { name: 'Return' }));
        const ask = await screen.findByRole('dialog', { name: 'Return this week' });
        fireEvent.click(within(ask).getByRole('button', { name: 'Return' }));
        expect(await within(ask).findByRole('alert')).toHaveTextContent('Say why');
        expect(sent(calls, 'POST')).toHaveLength(0);
        fireEvent.change(within(ask).getByRole('textbox', { name: /Explanation/ }), { target: { value: ' Wednesday is missing ' } });
        fireEvent.click(within(ask).getByRole('button', { name: 'Return' }));
        await waitFor(() => expect(sent(calls, 'POST')).toMatchObject([{ path: '/pm/timesheets/ts-1/return', ifMatch: '"4"', body: { explanation: 'Wednesday is missing' } }]));
    });

    it('shows the decided weeks, and adds the next page', async () => {
        installFetch({
            'GET /pm/timesheets?status=SUBMITTED': list([]),
            'GET /pm/timesheets?status=DECIDED': list([row({ status: 'APPROVED', decidedByName: 'Ana' })], { hasNextPage: true, nextCursor: 'c2' }),
            'GET /pm/timesheets?status=DECIDED&cursor=c2': list([row({ id: 'ts-2', personName: null, status: 'RETURNED', decidedByName: 'Ana' })]),
        });
        renderPm(view);
        expect(await screen.findByText('No weeks are waiting for a decision')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('radio', { name: 'Decided' }));
        expect(await screen.findByText('Approved by Ana')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
        expect(await screen.findByText('Returned by Ana')).toBeInTheDocument();
        expect(screen.getByText('A former member')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    });
});

describe('Time totals', () => {
    const totals = (rates: boolean): TimeTotalsData => ({
        filter: { from: '2026-11-01', to: '2026-11-27' },
        groupBy: 'project',
        groups: [{ key: 'p-1', subject: { kind: 'project', projectId: 'p-1', name: 'Client', keyPrefix: 'TME', teamId: 't', deleted: true }, minutes: 120, billableMinutes: 90, entries: 2, amountMinor: rates ? 18_000 : null, noRateMinutes: rates ? 30 : null }],
        total: { minutes: 120, billableMinutes: 90, entries: 2, amountMinor: rates ? 18_000 : null, noRateMinutes: rates ? 30 : null },
        currency: rates ? 'EUR' : null,
        viewer: { rates },
    });
    const view = <TimeTotalsView affordances={ALL} today="2026-11-27" projects={[{ id: 'p-1', name: 'Client', keyPrefix: 'TME' }]} />;

    beforeEach(() => {
        mockPathname = '/t/acme/pm/time/totals';
    });

    it("shows a rates holder the amounts and the time with no rate, for the month so far, and adds up by what they pick", async () => {
        const calls = installFetch({ ...MEMBERS, 'GET /pm/time-totals': { body: totals(true) } });
        const { container } = renderPm(view);
        expect(await screen.findByText('TME Client (deleted)')).toBeInTheDocument();
        expect(screen.getByText('Amount (EUR)')).toBeInTheDocument();
        expect(screen.getByTestId('pm-time-totals-total')).toHaveTextContent('Total 2h, billable 1h 30m, 2 entries · €180.00 · 30m billable with no rate');
        expect(await axe(container)).toHaveNoViolations();
        expect(calls.some((c) => c.path === '/pm/time-totals?from=2026-11-01&to=2026-11-27&groupBy=project')).toBe(true);
        // The same filter as a file, whatever it is added up by.
        const file = within(screen.getByRole('group', { name: 'Export' }));
        expect(file.getByRole('link', { name: 'Export CSV' })).toHaveAttribute('href', '/api/t/acme/pm/time-totals/export?from=2026-11-01&to=2026-11-27&format=csv');
        expect(file.getByRole('link', { name: 'Export Excel' })).toHaveAttribute('href', '/api/t/acme/pm/time-totals/export?from=2026-11-01&to=2026-11-27&format=xlsx');
        fireEvent.click(screen.getByRole('radio', { name: 'Person' }));
        await waitFor(() => expect(calls.some((c) => c.path.endsWith('&groupBy=person'))).toBe(true));
    });

    it('shows no money to anybody else', async () => {
        installFetch({ ...MEMBERS, 'GET /pm/time-totals': { body: totals(false) } });
        renderPm(view);
        await screen.findByText('TME Client (deleted)');
        expect(screen.queryByText(/Amount/)).toBeNull();
        expect(screen.getByTestId('pm-time-totals-total')).toHaveTextContent(/2 entries$/);
    });

    it('offers no export of nothing, nor of more than a file holds, and says which', async () => {
        const none = totals(false);
        installFetch({ ...MEMBERS, 'GET /pm/time-totals': { body: { ...none, groups: [], total: { ...none.total, minutes: 0, billableMinutes: 0, entries: 0 } } } });
        const { unmount } = renderPm(view);
        await screen.findByText('No time was recorded in this range');
        expect(screen.queryByRole('link', { name: /^Export/ })).toBeNull();
        unmount();
        installFetch({ ...MEMBERS, 'GET /pm/time-totals': { body: { ...none, total: { ...none.total, entries: 50_001 } } } });
        renderPm(view);
        await screen.findByText('TME Client (deleted)');
        expect(screen.queryByRole('link', { name: /^Export/ })).toBeNull();
        expect(screen.getByText('An export holds at most 50,000 entries. Choose a shorter range to export it.')).toBeInTheDocument();
    });

    it('says why a window is refused, and shows no figures under it', async () => {
        installFetch({ ...MEMBERS, 'GET /pm/time-totals': refusal('Name a window of at most 366 days.', 'TIME_RANGE', 400) });
        renderPm(view);
        expect(await screen.findByText('Name a window of at most 366 days.')).toBeInTheDocument();
        expect(screen.queryByTestId('pm-time-totals-total')).toBeNull();
    });
});

describe('the settings and the rates', () => {
    const settings = (over: Partial<TimeSettingsData> = {}): TimeSettingsData => ({ approvalRequired: false, approvalRecipientListId: null, currency: 'EUR', version: 2, viewer: { manage: true, currency: true }, ...over });
    const rate = (over: Partial<BillableRateData>): BillableRateData => ({ id: 'r-1', level: 'WORKSPACE', projectId: null, userId: null, hourlyRateMinor: 10_000, effectiveFrom: '2026-01-01', createdAt: '2026-01-01T00:00:00.000Z', removable: false, ...over });
    const book = (rates: BillableRateData[]): BillableRatesData => ({ currency: 'EUR', rates, today: '2026-11-27' });
    const LISTS = { 'GET /pm/recipient-lists': { body: [] } };

    it('turns approval on by the version read, and sets a rate typed with a decimal comma', async () => {
        mockLocale = 'bg';
        bindDateLocale('bg');
        const calls = installFetch({
            ...MEMBERS,
            ...LISTS,
            'GET /pm/time-settings': { body: settings() },
            'GET /pm/billable-rates': { body: book([rate({}), rate({ id: 'r-2', level: 'MEMBER', userId: 'u-bob', hourlyRateMinor: null })]) },
            'PUT /pm/time-settings': { body: settings({ approvalRequired: true }) },
            'PUT /pm/billable-rates/workspace': { body: rate({}) },
        });
        const { container } = renderPm(<TimeTrackingSettings rates />);
        const form = await screen.findByRole('form', { name: 'Задаване на ставка: работното пространство' });
        expect(screen.getByRole('list', { name: 'Ставки на членовете' })).toHaveTextContent('BobБез ставка');
        expect(await axe(container)).toHaveNoViolations();
        fireEvent.click(screen.getByRole('switch', { name: 'Отчетите за работното време се одобряват' }));
        await waitFor(() => expect(sent(calls, 'PUT')).toMatchObject([{ path: '/pm/time-settings', ifMatch: '"2"', body: { approvalRequired: true } }]));
        const amount = within(form).getByRole('textbox', { name: 'Почасова ставка (EUR)' });
        fireEvent.change(amount, { target: { value: 'много' } });
        fireEvent.click(within(form).getByRole('button', { name: 'Задаване на ставка' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('например 120 или 120,50');
        fireEvent.change(amount, { target: { value: '120,50' } });
        fireEvent.click(within(form).getByRole('button', { name: 'Задаване на ставка' }));
        await waitFor(() => expect(sent(calls, 'PUT').at(-1)).toMatchObject({ path: '/pm/billable-rates/workspace', body: { hourlyRateMinor: 12_050 } }));
    });

    it('asks no rate for a person who sees none', async () => {
        const calls = installFetch({ ...MEMBERS, ...LISTS, 'GET /pm/time-settings': { body: settings({ currency: null, viewer: { manage: true, currency: false } }) } });
        renderPm(<TimeTrackingSettings rates={false} />);
        await screen.findByRole('switch', { name: 'Timesheets need approval' });
        expect(screen.queryByRole('heading', { name: 'Rates' })).toBeNull();
        expect(calls.filter((c) => c.path.includes('billable-rates'))).toEqual([]);
    });

    it("changes a project's billable default by its version, and removes a future rate only when the undo window closes", async () => {
        const project = { id: 'p-1', name: 'Client', keyPrefix: 'TME', version: 7, timeBillableByDefault: false };
        const calls = installFetch({
            'GET /pm/projects/p-1': { body: project },
            'GET /pm/billable-rates': { body: book([rate({ id: 'r-3', level: 'PROJECT', projectId: 'p-1', effectiveFrom: '2027-01-01', removable: true }), rate({ id: 'r-4', level: 'PROJECT', projectId: 'p-9' })]) },
            'PUT /pm/projects/p-1/billable-default': { body: { ...project, timeBillableByDefault: true, version: 8 } },
        });
        renderPm(<ProjectTimeDialog projectId="p-1" projectName="Client" onClose={() => {}} />);
        const history = await screen.findByRole('list', { name: 'Rates of Client' });
        expect(within(history).getAllByRole('listitem')).toHaveLength(1);
        expect(history).toHaveTextContent('From 01 Jan 2027: €100.00 an hour');
        fireEvent.click(await screen.findByRole('switch', { name: 'New time is billable' }));
        await waitFor(() => expect(sent(calls, 'PUT')).toMatchObject([{ path: '/pm/projects/p-1/billable-default', ifMatch: '"7"', body: { billableByDefault: true } }]));
        fireEvent.click(screen.getByRole('button', { name: 'Remove the rate from 01 Jan 2027' }));
        await waitFor(() => expect(screen.queryByRole('list', { name: 'Rates of Client' })).toBeNull());
        expect(sent(calls, 'DELETE')).toHaveLength(0);
        fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
        expect(await screen.findByRole('list', { name: 'Rates of Client' })).toBeInTheDocument();
        expect(sent(calls, 'DELETE')).toHaveLength(0);
    });
});
