/**
 * The PM module's calendar sync in the browser (Islestone module A18c;
 * Islestone's `tests/rendered/calendar-sync.test.tsx`, sub-phases 3.3b and
 * 3.3c, same licensor; its owner decisions 229, 232, 234, 235 and 237), with
 * the copy of both languages over the real reads and writes (only `fetch` and
 * the navigation away are stand-ins):
 *
 *   - the person's section says what leaves, offers a provider only where the
 *     server says so, leaves for the provider's URL on Connect, adds the items
 *     to a calendar that is connected already without leaving (owner decision
 *     825), says a read-only feed is one, shows how connecting ended and a
 *     refused connection's remedy, sends "Resync" and "Recreate" at once and
 *     takes the items out only when the undo window closes;
 *   - the notification preferences show it only where the server offers it;
 *   - the settings turn it on, show counts and never people, link to Platform's
 *     Integrations for Microsoft 365 only for who may open it, and read nothing
 *     without the key or the deployment's switch.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
jest.mock('next/navigation', () => {
    const router = { push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() };
    return { useParams: () => ({ tenantSlug: 'acme' }), useRouter: () => router, usePathname: () => '/t/acme/pm/inbox/notification-preferences', useSearchParams: () => new URLSearchParams() };
});
const mockLeave = jest.fn();
jest.mock('@/components/pm/calendar-sync/navigate', () => ({ leaveFor: (url: string) => mockLeave(url) }));

import { CalendarSyncSection } from '@/components/pm/calendar-sync/CalendarSyncSection';
import { NotificationPreferencesView } from '@/components/pm/inbox/NotificationPreferencesView';
import { CalendarSyncSettings } from '@/components/pm/settings/CalendarSyncSettings';
import { __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import type { CalendarSyncSettingsView, MyCalendarSyncView } from '@/lib/pm/calendar-sync/types';
import { TenantProvider } from '@/lib/tenant-context-provider';

interface Call {
    method: string;
    path: string;
    body: unknown;
}

/** Answer `METHOD /path` under the workspace's API; anything else is a 500. */
function installFetch(routes: Record<string, unknown>): Call[] {
    const calls: Call[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const call: Call = { method: init?.method ?? 'GET', path: String(input).replace(/^.*\/api\/t\/acme/, ''), body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined };
        calls.push(call);
        const known = `${call.method} ${call.path}` in routes;
        const text = JSON.stringify(known ? routes[`${call.method} ${call.path}`] : { error: { code: 'NO_ROUTE', message: `no route ${call.method} ${call.path}` } });
        return { ok: known, status: known ? 200 : 500, url: call.path, headers: new Headers(), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
    return calls;
}

function show(ui: React.ReactElement) {
    const moduleRoles = { PM: 'MEMBER' };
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

const READ = 'GET /pm/calendar-sync/connections';
const SETTINGS = 'GET /pm/calendar-sync-settings';
type Connection = MyCalendarSyncView['connections'][number];
const connection = (over: Partial<Connection> = {}): Connection => ({ provider: 'GOOGLE', state: 'CONNECTED', connectedAt: '2026-11-20T08:00:00.000Z', lastSyncedAt: null, removedInCalendar: 0, ...over });
const mine = (over: Partial<MyCalendarSyncView> = {}): MyCalendarSyncView => ({
    syncEnabled: true,
    readOnly: false,
    providers: [
        { provider: 'GOOGLE', offered: true, unavailable: null, account: 'NONE' },
        { provider: 'MICROSOFT', offered: false, unavailable: 'MICROSOFT_NOT_AUTHORISED', account: 'NONE' },
    ],
    connections: [],
    items: { inWindow: 0, limit: 1000 },
    ...over,
});

beforeEach(() => {
    mockLocale = 'en';
    mockLeave.mockReset();
    __resetPendingUndoToastsForTest();
});
afterEach(() => {
    __resetPendingUndoToastsForTest();
    jest.useRealTimers();
});

describe("the person's Calendar sync section", () => {
    it('says what leaves, offers only what the server offers, and leaves for the provider on Connect', async () => {
        const calls = installFetch({ [READ]: mine(), 'POST /pm/calendar-sync/connect?provider=google': { connected: false, authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=x' } });
        const { container } = show(<CalendarSyncSection outcome={null} />);
        expect(await screen.findByText(/^Your open items' titles, due dates and links, and your projects' milestones, in a calendar called Inflect/)).toBeInTheDocument();
        fireEvent.click(await screen.findByRole('button', { name: 'Connect Google Calendar' }));
        await waitFor(() => expect(mockLeave).toHaveBeenCalledWith('https://accounts.google.com/o/oauth2/v2/auth?state=x'));
        expect(screen.queryByRole('button', { name: 'Connect Outlook Calendar' })).toBeNull();
        expect(screen.getByText(/has not authorised calendar access yet/)).toBeInTheDocument();
        expect(screen.queryByRole('status')).toBeNull();
        expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('a calendar that is connected already, for the deadlines: the items are added to it, and nobody leaves', async () => {
        const [google, microsoft] = mine().providers;
        const calls = installFetch({ [READ]: mine({ providers: [{ ...google!, account: 'CONNECTED' }, microsoft!] }), 'POST /pm/calendar-sync/connect?provider=google': { connected: true } });
        const { container } = show(<CalendarSyncSection outcome={null} />);
        expect(await screen.findByText(/Inflect already has a calendar here, for your deadlines/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Add my items to Google Calendar' }));
        expect(await screen.findByText('Your items are being added to your calendar: they appear within a few minutes.')).toBeInTheDocument();
        expect(mockLeave).not.toHaveBeenCalled();
        await waitFor(() => expect(calls.filter((c) => c.method === 'GET').length).toBeGreaterThanOrEqual(2));
        expect(await axe(container)).toHaveNoViolations();
    });

    it('a calendar that is being emptied offers nothing until it is', async () => {
        const [google, microsoft] = mine().providers;
        installFetch({ [READ]: mine({ providers: [{ ...google!, account: 'ENDING' }, microsoft!] }) });
        show(<CalendarSyncSection outcome={null} />);
        expect(await screen.findByText(/Inflect is still removing its events here/)).toBeInTheDocument();
        expect(screen.queryByRole('button')).toBeNull();
    });

    it("says a refused connect in the server's words, and stays", async () => {
        installFetch({ [READ]: mine() });
        const answered = global.fetch;
        global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            if (init?.method !== 'POST') return answered(input, init);
            const body = { error: { code: 'CONFLICT', message: 'Your events are still being removed from this calendar.' } };
            return { ok: false, status: 409, url: String(input), headers: new Headers(), json: async () => body, text: async () => JSON.stringify(body) } as Response;
        }) as unknown as typeof fetch;
        show(<CalendarSyncSection outcome={null} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Connect Google Calendar' }));
        expect(await screen.findByText('Your events are still being removed from this calendar.')).toBeInTheDocument();
        expect(mockLeave).not.toHaveBeenCalled();
    });

    it("a read-only feed says so; how connecting ended, and a refused connection's remedy", async () => {
        installFetch({ [READ]: mine({ readOnly: true, connections: [connection({ state: 'REVOKED' })], items: { inWindow: 1240, limit: 1000 } }) });
        show(<CalendarSyncSection outcome="connect_declined" />);
        expect(await screen.findByText(/nothing is read back from your calendar/)).toBeInTheDocument();
        expect(screen.queryByText(/changes its due date here, as your own edit/)).toBeNull();
        expect(screen.getByRole('status')).toHaveTextContent('access was declined at the provider');
        expect(screen.getByText('Access was withdrawn at the provider.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Reconnect Google Calendar' })).toBeInTheDocument();
        // The cap is said only of a live connection.
        expect(screen.queryByText(/are in your calendar: the nearest ones/)).toBeNull();
    });

    it('who came back from the provider while the module may only be read is told so', async () => {
        installFetch({ [READ]: mine() });
        show(<CalendarSyncSection outcome="feed_refused" />);
        expect(await screen.findByRole('status')).toHaveTextContent('The calendar was not connected: your items may not be synced here now. Calendar sync may have been turned off, or this module can only be read for now.');
    });

    it('an outcome that is not one of the list is not shown', async () => {
        installFetch({ [READ]: mine() });
        show(<CalendarSyncSection outcome="<b>hello</b>" />);
        await screen.findByRole('button', { name: 'Connect Google Calendar' });
        expect(screen.queryByRole('status')).toBeNull();
    });

    it('tells an editor what is read back, and sends "Resync" at once for the deleted events', async () => {
        const calls = installFetch({ [READ]: mine({ connections: [connection({ removedInCalendar: 2 })] }), 'POST /pm/calendar-sync/connections?provider=google': { state: 'CONNECTED', resynced: 2 } });
        const { container } = show(<CalendarSyncSection outcome={null} />);
        expect(await screen.findByText(/changes its due date here, as your own edit/)).toBeInTheDocument();
        expect(screen.getByText(/^2 events you deleted in your calendar are not put back/)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^Recreate/ })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Resync Google Calendar' }));
        await waitFor(() => expect(calls.find((c) => c.method === 'POST')).toEqual({ method: 'POST', path: '/pm/calendar-sync/connections?provider=google', body: { action: 'resync' } }));
        expect(await screen.findByText('Resyncing: the events you deleted come back within a few minutes.')).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('a deleted calendar offers to be made again and to take the items out, not "Resync"', async () => {
        const calls = installFetch({ [READ]: mine({ connections: [connection({ state: 'CALENDAR_REMOVED' })] }), 'POST /pm/calendar-sync/connections?provider=google': { state: 'CONNECTED', resynced: 0 } });
        show(<CalendarSyncSection outcome={null} />);
        expect(await screen.findByText('The calendar Inflect was deleted from your account.')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Resync Google Calendar' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Remove my items from Google Calendar' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Make the calendar again in Google Calendar' }));
        await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ action: 'recreate' }));
    });

    it('an Outlook calendar that is connected while the organisation has no authorisation says that it is held', async () => {
        installFetch({ [READ]: mine({ connections: [connection({ provider: 'MICROSOFT' })] }) });
        const { container } = show(<CalendarSyncSection outcome={null} />);
        expect(await screen.findByText(/^Your organisation's Microsoft authorisation is not in force, so this calendar is not updated/)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Remove my items from Outlook Calendar' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Resync Outlook Calendar' })).toBeNull();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('a refused connection that cannot be made again says so; taking it off the list says that the events stay', async () => {
        const calls = installFetch({ [READ]: mine({ connections: [connection({ provider: 'MICROSOFT', state: 'REVOKED' })] }) });
        show(<CalendarSyncSection outcome={null} />);
        expect(await screen.findByText('It cannot be connected again now. The events stay until you delete the calendar Inflect yourself.')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^Reconnect/ })).toBeNull();
        expect(screen.queryByRole('button', { name: /^Remove my items/ })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Take Outlook Calendar off this list' }));
        expect(await screen.findByText('Taken off the list. The events stay in your calendar until you delete them.')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
        expect(calls.filter((c) => c.method === 'DELETE')).toEqual([]);
    });

    it('takes the items out only when the undo window closes; Undo sends nothing', async () => {
        const calls = installFetch({ [READ]: mine({ connections: [connection()], items: { inWindow: 1240, limit: 1000 } }), 'DELETE /pm/calendar-sync/connections?provider=google': { state: 'DISCONNECTING' } });
        show(<CalendarSyncSection outcome={null} />);
        expect(await screen.findByText('1,000 of 1,240 items are in your calendar: the nearest ones.')).toBeInTheDocument();
        const deletes = () => calls.filter((c) => c.method === 'DELETE').map((c) => c.path);
        fireEvent.click(screen.getByRole('button', { name: 'Remove my items from Google Calendar' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
        expect(deletes()).toEqual([]);

        jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick', 'setImmediate'] });
        fireEvent.click(screen.getByRole('button', { name: 'Remove my items from Google Calendar' }));
        expect(deletes()).toEqual([]);
        await act(async () => {
            await jest.advanceTimersByTimeAsync(5_100);
        });
        expect(deletes()).toEqual(['/pm/calendar-sync/connections?provider=google']);
    });

    it('speaks Bulgarian', async () => {
        mockLocale = 'bg';
        installFetch({ [READ]: mine({ syncEnabled: false, connections: [connection({ removedInCalendar: 1 })] }) });
        show(<CalendarSyncSection outcome="connected" />);
        expect(await screen.findByRole('button', { name: 'Повторно синхронизиране на Google Calendar' })).toBeInTheDocument();
        expect(screen.getByRole('heading', { level: 2, name: 'Синхронизиране с календар' })).toBeInTheDocument();
        expect(screen.getByText(/^1 събитие, което изтрихте в календара си, не се връща/)).toBeInTheDocument();
        expect(screen.getByText(/Собственик или администратор го включва от настройките/)).toBeInTheDocument();
        expect(screen.getByRole('status')).toHaveTextContent('Календарът ви е свързан.');
    });
});

describe('the notification preferences', () => {
    it('show the section only where the server offers it', async () => {
        const calls = installFetch({ [READ]: mine(), 'GET /pm/notification-preferences': { rows: [] } });
        const { unmount } = show(<NotificationPreferencesView initial={{ rows: [] }} calendarSync={null} />);
        await act(async () => {});
        expect(screen.queryByTestId('pm-calendar-sync-section')).toBeNull();
        expect(calls.filter((c) => c.path.includes('calendar'))).toEqual([]);
        unmount();
        show(<NotificationPreferencesView initial={{ rows: [] }} calendarSync={{ outcome: 'connected' }} />);
        expect(await screen.findByTestId('pm-calendar-sync-section')).toBeInTheDocument();
        expect(screen.getByRole('status')).toHaveTextContent('Your calendar is connected.');
    });
});

describe('Settings, Calendar sync', () => {
    const VIEW: CalendarSyncSettingsView = { syncEnabled: false, version: 1, google: { configured: true, connected: 3 }, microsoft: { configured: true, connected: 1, consentGranted: false }, removing: 2 };

    it('turns it on, shows counts and never people, and links to Integrations for Microsoft 365', async () => {
        const calls = installFetch({ [SETTINGS]: VIEW, 'PUT /pm/calendar-sync-settings': { ...VIEW, syncEnabled: true } });
        const { container } = show(<CalendarSyncSettings canManage open integrations />);
        expect(await screen.findByText('Connected: 3 Google, 1 Outlook.')).toBeInTheDocument();
        expect(screen.getByText('Removing the events from 2 calendars…')).toBeInTheDocument();
        expect(screen.getByText('Microsoft 365 is not authorised yet: members cannot connect Outlook calendars.')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Open Integrations' })).toHaveAttribute('href', '/t/acme/admin/integrations');
        fireEvent.click(screen.getByRole('switch', { name: 'Allow members to sync their calendars' }));
        await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ syncEnabled: true }));
        expect(await screen.findByText('Calendar sync turned on')).toBeInTheDocument();
        await waitFor(() => expect(screen.getByRole('switch', { name: 'Allow members to sync their calendars' })).toBeEnabled());
        expect(await axe(container)).toHaveNoViolations();
    });

    it('offers no link to a page the person may not open', async () => {
        installFetch({ [SETTINGS]: { ...VIEW, microsoft: { ...VIEW.microsoft, consentGranted: true } } });
        show(<CalendarSyncSettings canManage open integrations={false} />);
        expect(await screen.findByText("Microsoft 365 is authorised for your organisation's directory.")).toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'Open Integrations' })).toBeNull();
    });

    it("reads nothing without the key or the deployment's switch, and says why", async () => {
        const calls = installFetch({});
        const { unmount } = show(<CalendarSyncSettings canManage={false} open integrations={false} />);
        expect(screen.getByText('Only Owners and Admins can see and change calendar sync.')).toBeInTheDocument();
        unmount();
        show(<CalendarSyncSettings canManage open={false} integrations />);
        expect(screen.getByText('Calendar sync is not available on this deployment.')).toBeInTheDocument();
        await act(async () => {});
        expect(calls).toEqual([]);
    });
});
