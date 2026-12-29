/**
 * Slack in the PM module's pages (Islestone module A38d; Islestone's
 * `tests/rendered/chat-pages.test.tsx`, sub-phase 5.4a, same licensor; its owner
 * decisions 700, 701 and 703 to 705), with the copy of both languages over the
 * real reads and writes (only `fetch` and the navigation away are stand-ins):
 *
 *   - Settings → Chat: each Slack workspace with its state in words, who linked
 *     an account a page at a time, "Connect Slack" leaving for Slack or saying
 *     the refusal, "Disconnect" and "Remove" sent only when the undo window
 *     closes; nothing read without the key or the deployment's switch;
 *   - the channels rules post to (A38e), each with its state and the rules that
 *     name it, removed through the undo toast;
 *   - a person's linked accounts: what a link lets Slack do, "Link" leaving for
 *     Slack, "Unlink" through the undo toast, how the sign-in ended;
 *   - the notification preferences lead there only where the server says so.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { Toaster } from 'sonner';
import { SWRConfig } from 'swr';

let mockLocale: 'en' | 'bg' = 'en';
/** The copy of either language: `next-intl` is ESM, which jest cannot parse. */
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => {
    const router = { push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() };
    return { useParams: () => ({ tenantSlug: 'acme' }), useRouter: () => router, usePathname: () => '/t/acme/pm/inbox/linked-accounts', useSearchParams: () => new URLSearchParams() };
});
const mockLeave = jest.fn();
jest.mock('@/components/pm/calendar-sync/navigate', () => ({ leaveFor: (url: string) => mockLeave(url) }));

import { ChatAccounts } from '@/components/pm/chat/ChatAccounts';
import { ChatSettings } from '@/components/pm/chat/ChatSettings';
import { NotificationPreferencesView } from '@/components/pm/inbox/NotificationPreferencesView';
import { __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import type { ChatChannelData, ChatConnectionData, ChatIdentityData, ChatSettingsView, MyChatAccount } from '@/lib/pm/chat/types';
import { TenantProvider } from '@/lib/tenant-context-provider';

interface Call {
    method: string;
    path: string;
    body: unknown;
}

/** Answer `METHOD /path` under the workspace's API: a body, or `{ status, body }` for a refusal; no channel unless one is named, and anything else is a 500. */
function installFetch(routes: Record<string, unknown>): Call[] {
    const calls: Call[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const call: Call = { method: init?.method ?? 'GET', path: String(input).replace(/^.*\/api\/t\/acme/, ''), body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined };
        calls.push(call);
        const answer = routes[`${call.method} ${call.path}`] ?? (call.path === '/pm/chat/channels' && call.method === 'GET' ? { mayManage: true, channels: [] } : undefined) ?? { status: 500, body: { error: { code: 'NO_ROUTE', message: `no route ${call.method} ${call.path}` } } };
        const { status, body } = typeof answer === 'object' && answer !== null && 'status' in answer ? (answer as { status: number; body: unknown }) : { status: 200, body: answer };
        const text = JSON.stringify(body);
        return { ok: status < 400, status, url: call.path, headers: new Headers(), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
    return calls;
}

function show(ui: React.ReactElement) {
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
                {ui}
                <Toaster />
            </TenantProvider>
        </SWRConfig>,
    );
}

const CONNECTIONS = '/pm/chat/connections';
const MINE = '/pm/chat/accounts';
const CHANNELS = '/pm/chat/channels';
const channel = (over: Partial<ChatChannelData> = {}): ChatChannelData => ({ id: 'ch1', connectionId: 'c1', name: 'site', status: 'ENABLED', removalReason: null, sharedOutside: false, postable: true, addedBy: 'Ana Petrova', addedAt: '2026-12-01T08:00:00.000Z', rules: { count: 0, ofWorkspace: 0, projects: [] }, ...over });
const connection = (over: Partial<ChatConnectionData> = {}): ChatConnectionData => ({ id: 'c1', provider: 'SLACK', name: 'Acme Build', state: 'CONNECTED', stopReason: null, connectedAt: '2026-11-20T08:00:00.000Z', lastReceivedAt: null, linkedAccounts: 2, version: 1, ...over });
const settings = (connections: ChatConnectionData[], over: Partial<ChatSettingsView> = {}): ChatSettingsView => ({ mayManage: true, connections, connectionLimit: 5, ...over });
const member = (id: string, name: string | null, lastActedAt: string | null = null): ChatIdentityData => ({ id, userId: `u-${id}`, name, linkedAt: '2026-11-21T08:00:00.000Z', lastActedAt });
const account = (over: Partial<MyChatAccount> = {}): MyChatAccount => ({ connectionId: 'c1', provider: 'SLACK', name: 'Acme Build', state: 'CONNECTED', identity: null, ...over });
const deletes = (calls: Call[]) => calls.filter((c) => c.method === 'DELETE').map((c) => c.path);
const settle = () => act(async () => void (await jest.advanceTimersByTimeAsync(10_000)));

beforeEach(() => {
    mockLocale = 'en';
    mockLeave.mockClear();
});
afterEach(() => {
    __resetPendingUndoToastsForTest();
    jest.useRealTimers();
});

describe('Settings, Chat', () => {
    it('shows each Slack workspace with its state, and who linked an account a page at a time', async () => {
        const calls = installFetch({
            [`GET ${CONNECTIONS}`]: settings([connection(), connection({ id: 'c2', name: 'Acme Sales', state: 'REMOVED_AT_PROVIDER', stopReason: 'TOKEN_REFUSED' })]),
            [`GET ${CONNECTIONS}/c1/accounts`]: { identities: [member('i1', 'Ana Petrova', '2026-12-01T08:00:00.000Z')], nextCursor: 'more' },
            [`GET ${CONNECTIONS}/c1/accounts?cursor=more`]: { identities: [member('i2', null)], nextCursor: null },
        });
        const { container } = show(<ChatSettings canManage open outcome="connected" back={{ smart: true }} />);
        expect(await screen.findByRole('heading', { level: 2, name: 'Acme Build' })).toBeInTheDocument();
        expect(screen.getByRole('status')).toHaveTextContent('Slack is connected.');
        const stopped = screen.getByRole('region', { name: 'Acme Sales' });
        expect(stopped).toHaveTextContent('Access revoked in Slack');
        expect(stopped).toHaveTextContent('Connect Slack again to use it');
        // Who linked an account is read when it is opened, not with the page.
        expect(calls.map((c) => c.path)).toEqual([CONNECTIONS, CHANNELS]);
        fireEvent.click(screen.getByRole('button', { name: 'Linked accounts (2) in Acme Build' }));
        expect(await screen.findByText('Ana Petrova')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
        expect(await screen.findByText('A former member')).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('leaves for Slack on "Connect Slack", and says a refusal in the server\'s words', async () => {
        const calls = installFetch({ [`GET ${CONNECTIONS}`]: settings([]), [`POST ${CONNECTIONS}`]: { authorizeUrl: 'https://slack.com/oauth/v2/authorize?x=1' } });
        const { unmount } = show(<ChatSettings canManage open outcome={null} />);
        expect(await screen.findByText('No Slack workspace connected yet')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Connect Slack' }));
        await waitFor(() => expect(mockLeave).toHaveBeenCalledWith('https://slack.com/oauth/v2/authorize?x=1'));
        expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
        unmount();

        installFetch({ [`GET ${CONNECTIONS}`]: settings([]), [`POST ${CONNECTIONS}`]: { status: 409, body: { error: { code: 'CONFLICT', message: 'This workspace already has 5 Slack connections.' } } } });
        show(<ChatSettings canManage open outcome={null} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Connect Slack' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('This workspace already has 5 Slack connections.');
        expect(mockLeave).toHaveBeenCalledTimes(1);
    });

    it('disconnects when the undo window closes, showing it at once, and offers no sixth connection', async () => {
        jest.useFakeTimers();
        const five = ['c1', 'c2', 'c3', 'c4', 'c5'].map((id) => connection({ id, name: `Acme ${id}` }));
        const calls = installFetch({ [`GET ${CONNECTIONS}`]: settings(five), [`DELETE ${CONNECTIONS}/c1`]: { ok: true } });
        show(<ChatSettings canManage open outcome={null} />);
        const disconnect = await screen.findByRole('button', { name: 'Disconnect Acme c1' });
        expect(screen.queryByRole('button', { name: 'Connect Slack' })).toBeNull();
        expect(screen.getByText(/has its 5 Slack connections/)).toBeInTheDocument();
        fireEvent.click(disconnect);
        await waitFor(() => expect(screen.getByRole('region', { name: 'Acme c1' })).toHaveTextContent('Disconnecting'));
        expect(screen.queryByRole('button', { name: 'Disconnect Acme c1' })).toBeNull();
        expect(deletes(calls)).toEqual([]);
        await settle();
        expect(deletes(calls)).toEqual([`${CONNECTIONS}/c1`]);
    });

    it('offers to connect again where Slack stopped one of five', async () => {
        installFetch({ [`GET ${CONNECTIONS}`]: settings([connection({ state: 'REMOVED_AT_PROVIDER', stopReason: 'UNINSTALLED_AT_PROVIDER' }), ...['c2', 'c3', 'c4', 'c5'].map((id) => connection({ id }))]) });
        show(<ChatSettings canManage open outcome={null} />);
        expect(await screen.findByRole('button', { name: 'Connect Slack' })).toBeInTheDocument();
        expect(screen.getByText('Removed in Slack')).toBeInTheDocument();
    });

    it('lists the channels rules post to with their state and rules, and removes one through the undo toast', async () => {
        jest.useFakeTimers();
        const channels = [
            channel({ rules: { count: 3, ofWorkspace: 1, projects: ['Bridge', 'Tunnel'] } }),
            channel({ id: 'ch2', name: 'partners', sharedOutside: true, postable: false, addedBy: null, rules: { count: 1, ofWorkspace: 0, projects: [] } }),
            channel({ id: 'ch3', name: 'old', status: 'REMOVED', removalReason: 'ARCHIVED', postable: false }),
            channel({ id: 'ch4', name: 'sales', postable: false }),
        ];
        const calls = installFetch({ [`GET ${CONNECTIONS}`]: settings([connection()]), [`GET ${CHANNELS}`]: { mayManage: true, channels }, [`DELETE ${CHANNELS}/ch1`]: { removed: true } });
        const { container } = show(<ChatSettings canManage open outcome={null} />);
        const list = await screen.findByRole('list', { name: 'Channels rules post to' });
        const rows = within(list).getAllByRole('listitem').map((li) => li.textContent);
        expect(rows[0]).toContain("#siteRules can post here");
        expect(rows[0]).toContain("3 rules post here: the workspace's rules, Bridge, Tunnel");
        expect(rows[1]).toContain('Shared with another organisation: nothing is posted');
        expect(rows[1]).toContain('1 rule posts here: projects you cannot see');
        expect(rows[1]).toContain('Added by a former member');
        expect(rows[2]).toContain('Archived in Slack');
        expect(rows[3]).toContain('Its Slack connection is stopped');
        jest.useRealTimers();
        expect(await axe(container)).toHaveNoViolations();
        jest.useFakeTimers();
        fireEvent.click(screen.getByRole('button', { name: 'Remove the channel #site' }));
        await waitFor(() => expect(within(list).queryByText('#site')).toBeNull());
        expect(deletes(calls)).toEqual([]);
        await settle();
        expect(deletes(calls)).toEqual([`${CHANNELS}/ch1`]);
    });

    it("removes a member's link through the undo toast", async () => {
        jest.useFakeTimers();
        const calls = installFetch({ [`GET ${CONNECTIONS}`]: settings([connection({ linkedAccounts: 1 })]), [`GET ${CONNECTIONS}/c1/accounts`]: { identities: [member('i1', 'Ana Petrova')], nextCursor: null }, [`DELETE ${MINE}/i1`]: { ok: true } });
        show(<ChatSettings canManage open outcome={null} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Linked accounts (1) in Acme Build' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Remove the linked account of Ana Petrova' }));
        await waitFor(() => expect(within(screen.getByRole('list', { name: 'Linked accounts in Acme Build' })).queryByText('Ana Petrova')).toBeNull());
        expect(deletes(calls)).toEqual([]);
        await settle();
        expect(deletes(calls)).toEqual([`${MINE}/i1`]);
    });

    it('reads nothing without the key or the deployment\'s switch, and says why', () => {
        const calls = installFetch({});
        const { unmount } = show(<ChatSettings canManage={false} open outcome={null} />);
        expect(screen.getByText('Only Owners and Admins can see and change chat connections.')).toBeInTheDocument();
        unmount();
        show(<ChatSettings canManage open={false} outcome="connected" />);
        expect(screen.getByText('Slack is not available on this deployment.')).toBeInTheDocument();
        expect(screen.queryByRole('status')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Connect Slack' })).toBeNull();
        expect(calls).toEqual([]);
    });
});

describe("a person's linked accounts", () => {
    it('says what a link lets Slack do, leaves for Slack on "Link", and offers none where the connection stopped', async () => {
        const calls = installFetch({ [`GET ${MINE}`]: { accounts: [account(), account({ connectionId: 'c2', name: 'Acme Sales', state: 'REMOVED_AT_PROVIDER' })] }, [`POST ${MINE}/link`]: { authorizeUrl: 'https://slack.com/openid/connect/authorize?x=1' } });
        const { container } = show(<ChatAccounts open outcome="in_use" back={{ smart: true }} />);
        expect(await screen.findByRole('heading', { level: 2, name: 'Slack: Acme Build' })).toBeInTheDocument();
        expect(screen.getByRole('status')).toHaveTextContent('That Slack account is linked to another member.');
        expect(screen.getByRole('region', { name: 'What a link lets Slack do' })).toHaveTextContent('Nothing else');
        expect(within(screen.getByRole('region', { name: 'Slack: Acme Sales' })).queryByRole('button')).toBeNull();
        expect(await axe(container)).toHaveNoViolations();
        fireEvent.click(screen.getByRole('button', { name: 'Link your account in Acme Build' }));
        await waitFor(() => expect(mockLeave).toHaveBeenCalledWith('https://slack.com/openid/connect/authorize?x=1'));
        expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ connectionId: 'c1' });
    });

    it('who came back from Slack while the module may only be read is told so', async () => {
        installFetch({ [`GET ${MINE}`]: { accounts: [account()] } });
        show(<ChatAccounts open outcome="read_only" />);
        expect(await screen.findByRole('status')).toHaveTextContent('Your Slack account was not linked: this module can be read but not changed for now.');
    });

    it('unlinks when the undo window closes; undone, the link is shown again and nothing is sent', async () => {
        jest.useFakeTimers();
        const own = { id: 'i1', linkedAt: '2026-11-21T08:00:00.000Z', lastActedAt: null };
        const calls = installFetch({ [`GET ${MINE}`]: { accounts: [account({ identity: own })] }, [`DELETE ${MINE}/i1`]: { ok: true } });
        show(<ChatAccounts open outcome={null} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Unlink your account in Acme Build' }));
        expect(await screen.findByText('Your Slack account is not linked.')).toBeInTheDocument();
        fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
        expect(await screen.findByRole('button', { name: 'Unlink your account in Acme Build' })).toBeInTheDocument();
        await settle();
        expect(deletes(calls)).toEqual([]);
        fireEvent.click(screen.getByRole('button', { name: 'Unlink your account in Acme Build' }));
        await settle();
        expect(deletes(calls)).toEqual([`${MINE}/i1`]);
    });

    it('speaks Bulgarian, and reads nothing while the deployment is closed', async () => {
        mockLocale = 'bg';
        const calls = installFetch({ [`GET ${MINE}`]: { accounts: [] } });
        const { unmount } = show(<ChatAccounts open outcome={null} />);
        expect(screen.getByRole('heading', { level: 1, name: 'Свързани профили' })).toBeInTheDocument();
        expect(await screen.findByText(/Още няма работно пространство в Slack/)).toBeInTheDocument();
        unmount();
        calls.length = 0;
        show(<ChatAccounts open={false} outcome={null} />);
        expect(screen.getByText('Slack не е наличен в тази инсталация.')).toBeInTheDocument();
        expect(calls).toEqual([]);
    });
});

describe('the notification preferences', () => {
    it('lead to the linked accounts only where the server says the person may link one', async () => {
        installFetch({ 'GET /pm/notification-preferences': { rows: [] } });
        const { unmount } = show(<NotificationPreferencesView initial={{ rows: [] }} linkedAccounts />);
        expect(await screen.findByRole('link', { name: 'Open linked accounts' })).toHaveAttribute('href', '/t/acme/pm/inbox/linked-accounts');
        unmount();
        show(<NotificationPreferencesView initial={{ rows: [] }} linkedAccounts={false} />);
        expect(screen.queryByRole('link', { name: 'Open linked accounts' })).toBeNull();
    });
});
