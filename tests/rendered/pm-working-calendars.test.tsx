/**
 * The PM module's settings → Working calendars (Islestone module A14c;
 * Islestone's `working-calendars.test.tsx`, same licensor; its owner decisions
 * 189 to 193), rendered: the workspace's calendar (the default until saved),
 * its form sending sorted weekdays, holidays added and removed through the
 * undo toast, "Copy last year's" sending the next year's dates, the teams with
 * their own calendar or the workspace's, and a team's page giving the team its
 * own calendar and taking it back through the undo toast. Every write is
 * offered only with the server's `manageWorkConfig`. Queries by role and
 * label; jest-axe on each page. The server pages' gate is held by
 * `tests/unit/admin-server-page-gate-render.test.ts`.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { SWRConfig } from 'swr';

jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const resolve = (ns: string, key: string): unknown =>
        `${ns}.${key}`.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), en);
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, params?: Record<string, unknown>) => {
            let v = resolve(ns, key);
            if (typeof v !== 'string') return key;
            if (params) for (const [p, val] of Object.entries(params)) v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
            return v as string;
        };
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/admin/pm/working-calendars',
    useSearchParams: () => new URLSearchParams(),
}));

jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// ─── sonner: the undo toast's factory captured, the plain toasts recorded ───
interface CustomCall {
    id: number;
    factory: (id: number) => React.ReactElement;
}
const mockCustomCalls: CustomCall[] = [];
const mockToasts: Array<{ kind: string; message: string }> = [];
jest.mock('sonner', () => {
    let next = 1;
    const record = (kind: string) => (message: string) => {
        mockToasts.push({ kind, message: String(message) });
        return next++;
    };
    const toast = Object.assign(record('message'), {
        success: record('success'),
        error: record('error'),
        info: record('info'),
        warning: record('warning'),
        custom: (factory: (id: number) => React.ReactElement) => {
            const id = next++;
            mockCustomCalls.push({ id, factory });
            return id;
        },
        dismiss: (id: string | number) => id,
    });
    return { toast, Toaster: () => null };
});

/** The reads: tenant-relative path → body (a function answers per call). */
const mockReads: Record<string, unknown> = {};
jest.mock('@/lib/api-client', () => ({
    ...jest.requireActual('@/lib/api-client'),
    apiGet: async (url: string) => {
        const path = url.replace(/^\/api\/t\/acme/, '');
        if (!(path in mockReads)) throw new Error(`unexpected read ${path}`);
        const body = mockReads[path];
        if (body instanceof Error) throw body;
        return typeof body === 'function' ? (body as () => unknown)() : body;
    },
}));

const mockSend = jest.fn();
jest.mock('@/lib/pm/data/api-client', () => ({
    ...jest.requireActual('@/lib/pm/data/api-client'),
    pmSend: (...args: unknown[]) => mockSend(...args),
}));

import { ApiClientError } from '@/lib/api-client';
import { __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';
import type { PmSettingsAffordances } from '@/components/pm/settings/settings-data';
import { TeamWorkingCalendarSettings, WorkingCalendarsSettings } from '@/components/pm/settings/WorkingCalendarSettings';
import type { TeamWorkingCalendarData, WorkingCalendarData, WorkingCalendarsOverview } from '@/lib/pm/scheduling/working-calendar';

const ALL: PmSettingsAffordances = { manageWorkConfig: true, createProject: true, editProject: true, archiveProject: true, manageCustomFields: true };
const NONE: PmSettingsAffordances = { manageWorkConfig: false, createProject: false, editProject: false, archiveProject: false, manageCustomFields: false };

const WS = '/pm/working-calendar';
const TEAM = '/pm/teams/t-core/working-calendar';

function calendar(over: Partial<WorkingCalendarData> = {}): WorkingCalendarData {
    return {
        id: 'cal-ws',
        teamId: null,
        name: 'Workspace',
        timeZone: 'Europe/Sofia',
        workingWeekdays: [1, 2, 3, 4, 5],
        holidays: [
            { id: 'h-1', day: '2027-01-01', name: 'New Year' },
            { id: 'h-2', day: '2027-03-03', name: 'Liberation Day' },
        ],
        version: 3,
        isDefault: false,
        ...over,
    };
}

function overview(ws: WorkingCalendarData = calendar()): WorkingCalendarsOverview {
    return {
        workspace: ws,
        teams: [
            { teamId: 't-core', teamName: 'Core', calendarId: null },
            { teamId: 't-island', teamName: 'Island', calendarId: 'cal-island' },
        ],
    };
}

/** The mirrored DataTable's empty action header cell is upstream's. */
const axeTable = (container: Element) => axe(container, { rules: { 'empty-table-header': { enabled: false } } });

/** Inside the shell's `<main>`, as the page renders (its headers are no banners there). */
function renderPage(ui: React.ReactElement) {
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <main>{ui}</main>
        </SWRConfig>,
    );
}

function refusal(message: string, status = 409): ApiClientError {
    return new ApiClientError(`Request failed with status ${status}`, 'CONFLICT', status, undefined, undefined, message);
}

/** Close the undo toast's window: the DELETE is sent from inside it. */
async function closeUndoWindow() {
    await act(async () => {
        await jest.advanceTimersByTimeAsync(6000);
    });
}

function clickUndo() {
    const last = mockCustomCalls[mockCustomCalls.length - 1];
    if (!last) throw new Error('no undo toast');
    const { onUndo, pendingId } = (last.factory(last.id) as unknown as { props: { onUndo: (id: string) => void; pendingId: string } }).props;
    act(() => onUndo(pendingId));
}

beforeEach(() => {
    for (const k of Object.keys(mockReads)) delete mockReads[k];
    mockSend.mockReset();
    mockCustomCalls.length = 0;
    mockToasts.length = 0;
    __resetPendingUndoToastsForTest();
});
afterEach(() => {
    __resetPendingUndoToastsForTest();
    jest.useRealTimers();
});

describe('Working calendars', () => {
    it('shows the calendar, its holidays and the teams, with no axe violations', async () => {
        mockReads[WS] = overview();
        const { container } = renderPage(<WorkingCalendarsSettings affordances={ALL} />);
        expect(await screen.findByRole('heading', { level: 2, name: 'Workspace calendar' })).toBeInTheDocument();
        expect(screen.getByRole('heading', { level: 1, name: 'Working calendars' })).toBeInTheDocument();
        const week = screen.getByRole('group', { name: 'Working weekdays' });
        expect(within(week).getAllByRole('checkbox')).toHaveLength(7);
        expect(within(week).getByLabelText('Monday')).toBeChecked();
        expect(within(week).getByLabelText('Saturday')).not.toBeChecked();
        expect(screen.getByLabelText('Name')).toHaveValue('Workspace');
        const row = screen.getByText('Liberation Day').closest('tr')!;
        expect(within(row).getByText('03 Mar 2027')).toBeInTheDocument();
        const teams = screen.getByTestId('pm-working-calendar-teams');
        expect(within(teams).getByText('Uses the workspace calendar')).toBeInTheDocument();
        expect(within(teams).getByText('Its own calendar')).toBeInTheDocument();
        expect(within(teams).getByRole('link', { name: 'Core' })).toHaveAttribute('href', '/t/acme/admin/pm/working-calendars/t-core');
        expect(await axeTable(container)).toHaveNoViolations();
    });

    it('says when nothing is saved yet', async () => {
        mockReads[WS] = overview(calendar({ id: null, isDefault: true, holidays: [], timeZone: 'UTC', version: 0 }));
        renderPage(<WorkingCalendarsSettings affordances={ALL} />);
        expect(await screen.findByText(/Not saved yet: the workspace counts Monday to Friday, with no holidays, in UTC/)).toBeInTheDocument();
        expect(screen.getByText('No holidays yet')).toBeInTheDocument();
        // Nothing to copy a year from.
        expect(screen.queryByRole('button', { name: /^Copy/ })).toBeNull();
    });

    it('saves the weekdays sorted, with the zone and the name', async () => {
        mockReads[WS] = overview();
        mockSend.mockResolvedValue(calendar());
        renderPage(<WorkingCalendarsSettings affordances={ALL} />);
        fireEvent.click(await screen.findByLabelText('Sunday'));
        fireEvent.click(screen.getByLabelText('Friday'));
        fireEvent.click(screen.getByRole('button', { name: 'Save working calendar' }));
        await waitFor(() =>
            expect(mockSend).toHaveBeenCalledWith('PUT', `/api/t/acme${WS}`, { name: 'Workspace', timeZone: 'Europe/Sofia', workingWeekdays: [1, 2, 3, 4, 7] }),
        );
        await waitFor(() => expect(mockToasts).toContainEqual({ kind: 'success', message: 'Working calendar saved' }));
    });

    it('refuses a week with no working day, and a calendar with no name, before anything is sent', async () => {
        mockReads[WS] = overview(calendar({ workingWeekdays: [1] }));
        renderPage(<WorkingCalendarsSettings affordances={ALL} />);
        fireEvent.click(await screen.findByLabelText('Monday'));
        fireEvent.click(screen.getByRole('button', { name: 'Save working calendar' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('Choose at least one working weekday.');
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: '  ' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save working calendar' }));
        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('A working calendar needs a name.'));
        expect(mockSend).not.toHaveBeenCalled();
    });

    it("shows the server's refusal of a save", async () => {
        mockReads[WS] = overview();
        mockSend.mockRejectedValue(refusal('That time zone is not known.', 400));
        renderPage(<WorkingCalendarsSettings affordances={ALL} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Save working calendar' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('That time zone is not known.');
    });

    it('asks for a date and a name before a holiday is sent', async () => {
        mockReads[WS] = overview();
        renderPage(<WorkingCalendarsSettings affordances={ALL} />);
        const form = await screen.findByRole('form', { name: 'Add holiday' });
        fireEvent.click(within(form).getByRole('button', { name: 'Add holiday' }));
        expect(await screen.findByRole('alert')).toHaveTextContent("Choose the holiday's date.");
        expect(mockSend).not.toHaveBeenCalled();
    });

    it("copies the latest year's holidays to the next", async () => {
        mockReads[WS] = overview();
        mockSend.mockResolvedValue({ calendar: calendar(), added: ['2028-01-01', '2028-03-03'], skipped: [] });
        renderPage(<WorkingCalendarsSettings affordances={ALL} />);
        fireEvent.click(await screen.findByRole('button', { name: "Copy 2027's holidays to 2028" }));
        await waitFor(() =>
            expect(mockSend).toHaveBeenCalledWith('POST', `/api/t/acme${WS}/holidays`, {
                holidays: [
                    { day: '2028-01-01', name: 'New Year' },
                    { day: '2028-03-03', name: 'Liberation Day' },
                ],
            }),
        );
    });

    it('removes a holiday only when the undo window closes', async () => {
        jest.useFakeTimers();
        mockReads[WS] = overview();
        mockSend.mockResolvedValue(calendar());
        renderPage(<WorkingCalendarsSettings affordances={ALL} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Remove the holiday Liberation Day (03 Mar 2027)' }));
        await waitFor(() => expect(screen.queryByText('Liberation Day')).toBeNull());
        expect(screen.getByText('New Year')).toBeInTheDocument();
        expect(mockSend).not.toHaveBeenCalled();
        await closeUndoWindow();
        expect(mockSend).toHaveBeenCalledWith('DELETE', `/api/t/acme${WS}/holidays/h-2`, undefined);
    });

    it('keeps unsaved settings when a holiday beside them changes', async () => {
        mockReads[WS] = overview();
        renderPage(<WorkingCalendarsSettings affordances={ALL} />);
        fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Office' } });
        fireEvent.click(screen.getByRole('button', { name: 'Remove the holiday Liberation Day (03 Mar 2027)' }));
        await waitFor(() => expect(screen.queryByText('Liberation Day')).toBeNull());
        expect(screen.getByLabelText('Name')).toHaveValue('Office');
    });

    it('brings a holiday back on Undo and sends nothing', async () => {
        jest.useFakeTimers();
        mockReads[WS] = overview();
        renderPage(<WorkingCalendarsSettings affordances={ALL} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Remove the holiday Liberation Day (03 Mar 2027)' }));
        await waitFor(() => expect(screen.queryByText('Liberation Day')).toBeNull());
        clickUndo();
        expect(await screen.findByText('Liberation Day')).toBeInTheDocument();
        await closeUndoWindow();
        expect(mockSend).not.toHaveBeenCalled();
    });

    it('offers no write to a reader the server says may not manage', async () => {
        mockReads[WS] = overview();
        renderPage(<WorkingCalendarsSettings affordances={NONE} />);
        expect(await screen.findByText('Only Islestone admins change working calendars.')).toBeInTheDocument();
        expect(await screen.findByText('Liberation Day')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Save working calendar' })).toBeNull();
        expect(screen.queryByRole('button', { name: /^Remove the holiday|^Copy/ })).toBeNull();
        expect(screen.queryByRole('form', { name: 'Add holiday' })).toBeNull();
        expect(screen.getByLabelText('Monday')).toBeDisabled();
        expect(screen.getByLabelText('Name')).toBeDisabled();
    });
});

describe("a team's working calendar", () => {
    const team = (cal: WorkingCalendarData | null): TeamWorkingCalendarData => ({ teamId: 't-core', teamName: 'Core', calendar: cal });

    it("gives the team its own calendar from the workspace's settings", async () => {
        Object.assign(mockReads, { [TEAM]: team(null), [WS]: overview() });
        mockSend.mockResolvedValue(team(calendar({ id: 'cal-core', teamId: 't-core', name: 'Core', holidays: [] })));
        const { container } = renderPage(<TeamWorkingCalendarSettings teamId="t-core" affordances={ALL} />);
        expect(await screen.findByRole('heading', { level: 1, name: 'Working calendar of Core' })).toBeInTheDocument();
        expect(await screen.findByRole('heading', { level: 2, name: 'Uses the workspace calendar' })).toBeInTheDocument();
        expect(await axeTable(container)).toHaveNoViolations();
        fireEvent.click(screen.getByRole('button', { name: 'Give this team its own calendar' }));
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('PUT', `/api/t/acme${TEAM}`, { name: 'Core', timeZone: 'Europe/Sofia', workingWeekdays: [1, 2, 3, 4, 5] }));
    });

    it("copies the workspace's holidays, only the dates the team lacks", async () => {
        const own = calendar({ id: 'cal-core', teamId: 't-core', name: 'Core', holidays: [{ id: 'h-9', day: '2027-01-01', name: 'New Year' }] });
        Object.assign(mockReads, { [TEAM]: team(own), [WS]: overview() });
        mockSend.mockResolvedValue({ calendar: own, added: ['2027-03-03'], skipped: [] });
        renderPage(<TeamWorkingCalendarSettings teamId="t-core" affordances={ALL} />);
        fireEvent.click(await screen.findByRole('button', { name: "Copy the workspace's holidays" }));
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('POST', `/api/t/acme${TEAM}/holidays`, { holidays: [{ day: '2027-03-03', name: 'Liberation Day' }] }));
    });

    it('goes back to the workspace calendar through the undo toast', async () => {
        jest.useFakeTimers();
        const own = calendar({ id: 'cal-core', teamId: 't-core', name: 'Core' });
        Object.assign(mockReads, { [TEAM]: team(own), [WS]: overview() });
        mockSend.mockResolvedValue(team(null));
        renderPage(<TeamWorkingCalendarSettings teamId="t-core" affordances={ALL} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Use the workspace calendar' }));
        expect(await screen.findByRole('heading', { level: 2, name: 'Uses the workspace calendar' })).toBeInTheDocument();
        expect(mockSend).not.toHaveBeenCalled();
        await closeUndoWindow();
        expect(mockSend).toHaveBeenCalledWith('DELETE', `/api/t/acme${TEAM}`, undefined);
    });

    it('keeps a holiday that is added again while its removal can still be undone', async () => {
        jest.useFakeTimers();
        const own = calendar({ id: 'cal-core', teamId: 't-core', name: 'Core', holidays: [{ id: 'h-9', day: '2027-01-01', name: 'New Year' }] });
        Object.assign(mockReads, { [TEAM]: team(own), [WS]: overview() });
        // The server still has the day, and passes it over.
        mockSend.mockResolvedValue({ calendar: own, added: ['2027-03-03'], skipped: ['2027-01-01'] });
        renderPage(<TeamWorkingCalendarSettings teamId="t-core" affordances={ALL} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Remove the holiday New Year (01 Jan 2027)' }));
        await waitFor(() => expect(screen.queryByText('New Year')).toBeNull());
        fireEvent.click(await screen.findByRole('button', { name: "Copy the workspace's holidays" }));
        expect(await screen.findByText('New Year')).toBeInTheDocument();
        await closeUndoWindow();
        expect(mockSend.mock.calls.map((c) => c[0])).toEqual(['POST']);
    });

    it('keeps the calendar, with its holidays, when the team is given it again at once', async () => {
        jest.useFakeTimers();
        const own = calendar({ id: 'cal-core', teamId: 't-core', name: 'Core' });
        Object.assign(mockReads, { [TEAM]: team(own), [WS]: overview() });
        mockSend.mockResolvedValue(team(own));
        renderPage(<TeamWorkingCalendarSettings teamId="t-core" affordances={ALL} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Use the workspace calendar' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Give this team its own calendar' }));
        expect(await screen.findByText('Liberation Day')).toBeInTheDocument();
        await closeUndoWindow();
        expect(mockSend).not.toHaveBeenCalled();
    });

    it('offers no write to a reader the server says may not manage', async () => {
        Object.assign(mockReads, { [TEAM]: team(null), [WS]: overview() });
        renderPage(<TeamWorkingCalendarSettings teamId="t-core" affordances={NONE} />);
        await screen.findByRole('heading', { level: 2, name: 'Uses the workspace calendar' });
        expect(screen.queryByRole('button', { name: 'Give this team its own calendar' })).toBeNull();
    });
});
