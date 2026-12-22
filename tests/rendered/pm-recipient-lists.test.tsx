/**
 * The PM recipient lists in the browser (Islestone module A12g2), rendered: a
 * scope's lists with their people; create, with the server's refusal kept in
 * the dialog; add a person, and take one off behind the undo toast; archive
 * and restore; the writes offered only where the server says so; and a list
 * added to an item's watchers, saying whom it left out. In English and in
 * Bulgarian; jest-axe on the page.
 *
 * Islestone's `tests/rendered/recipient-lists.test.tsx` (2.7e), same licensor;
 * its owner decisions 138 to 141.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';
import { Toaster } from 'sonner';
import { SWRConfig } from 'swr';

let mockLocale: 'en' | 'bg' = 'en';
/** The copy of either language: `next-intl` is ESM, which jest cannot parse. These messages use only `{name}`. */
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
jest.mock('next/navigation', () => {
    const router = { push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() };
    return { useParams: () => ({ tenantSlug: 'acme' }), useRouter: () => router, usePathname: () => '/t/acme/admin/pm/recipient-lists', useSearchParams: () => new URLSearchParams() };
});

import { RecipientListsView, type RecipientListsViewProps } from '@/components/pm/recipient-lists/RecipientListsView';
import { WatchersPanel } from '@/components/pm/work-items/detail/collab-panels';
import { __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';
import { KeyboardShortcutProvider } from '@/lib/hooks/use-keyboard-shortcut';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import type { RecipientListData } from '@/lib/pm/recipient-lists/types';
import { TenantProvider } from '@/lib/tenant-context-provider';

const list = (id: string, over: Partial<RecipientListData> = {}): RecipientListData => ({
    id,
    projectId: null,
    name: `List ${id}`,
    description: null,
    archived: false,
    memberUserIds: [],
    createdAt: '2027-01-04T09:00:00.000Z',
    updatedAt: '2027-01-04T09:00:00.000Z',
    ...over,
});
const MEMBERS = [
    { id: 'u-ana', name: 'Ana', email: 'ana@example.com', image: null },
    { id: 'u-bob', name: 'Bob', email: 'bob@example.com', image: null },
];

/** A small server: one scope's lists, the writes it saw, and one refusal to come. */
function server(lists: RecipientListData[]) {
    const calls: string[] = [];
    const fail = { next: null as string | null };
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input).replace(/^.*\/api\/t\/acme/, 'http://x'));
        const method = init?.method ?? 'GET';
        const sent = init?.body ? JSON.parse(String(init.body)) : {};
        if (method !== 'GET') calls.push(`${method} ${url.pathname} ${init?.body ?? ''}`.trim());
        const parts = url.pathname.split('/').filter(Boolean);
        const hit = lists.find((l) => parts.includes(l.id));
        let status = 200;
        let body: unknown = {};
        if (method !== 'GET' && fail.next) {
            status = 409;
            body = { error: { code: 'CONFLICT', message: fail.next } };
        } else if (parts.at(-1) === 'recipient-list') {
            body = { listId: sent.listId, added: ['u-bob'], alreadyWatching: [], skipped: 2 };
        } else if (url.pathname === '/pm/members') body = MEMBERS;
        else if (parts.at(-1) === 'watchers') body = [{ userId: 'u-ana', createdAt: '2027-01-04T09:00:00.000Z' }];
        else if (method === 'GET') body = lists;
        else if (parts.at(-1) === 'members') hit!.memberUserIds = [...hit!.memberUserIds.filter((id) => !(sent.remove ?? []).includes(id)), ...(sent.add ?? [])];
        else if (parts.at(-1) === 'archive') hit!.archived = sent.archived;
        else if (method === 'POST') lists.push(list('new', sent));
        else Object.assign(hit!, sent);
        const text = JSON.stringify(body);
        return { ok: status < 400, status, url: String(input), headers: new Headers(), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
    return { calls, fail };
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
                <KeyboardShortcutProvider>{ui}</KeyboardShortcutProvider>
                <Toaster />
            </TenantProvider>
        </SWRConfig>,
    );
}
const view = (over: Partial<RecipientListsViewProps> = {}) => <RecipientListsView project={null} canManage {...over} />;
const card = (name: string) => screen.findByRole('region', { name });

beforeEach(() => {
    mockLocale = 'en';
    __resetPendingUndoToastsForTest();
});
afterEach(() => {
    jest.useRealTimers();
});

describe('the PM recipient lists', () => {
    it('show each list with its people, the archived apart, with no axe violations', async () => {
        server([list('1', { name: 'Leads', description: 'Team leads', memberUserIds: ['u-ana', 'u-gone'] }), list('2', { name: 'Old', archived: true })]);
        const { container } = show(view());
        const leads = await card('Leads');
        expect(within(leads).getByText('Team leads')).toBeInTheDocument();
        await waitFor(() => expect(within(leads).getAllByRole('listitem').map((li) => li.firstChild?.textContent)).toEqual(['Ana', 'Former member']));
        expect(screen.getByText(/archived list/)).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('call nobody a former member before the members are read', async () => {
        server([list('1', { name: 'Leads', memberUserIds: ['u-ana'] })]);
        const answer = global.fetch;
        global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => (String(input).endsWith('/pm/members') ? new Promise<Response>(() => undefined) : answer(input, init))) as unknown as typeof fetch;
        show(view());
        expect(within(await card('Leads')).getByRole('listitem').firstChild).toHaveTextContent('…');
        expect(screen.queryByText('Former member')).toBeNull();
    });

    it("are read in the reader's language, and offer no write where the server allows none", async () => {
        mockLocale = 'bg';
        server([list('1', { name: 'Екип', projectId: 'p-1', memberUserIds: ['u-ana'] })]);
        show(view({ project: { id: 'p-1', name: 'Портал', archived: true }, canManage: false }));
        expect(await screen.findByRole('heading', { level: 1, name: 'Портал: списъци с получатели' })).toBeInTheDocument();
        expect(screen.getByText('Проектът е архивиран, затова списъците му не могат да се променят.')).toBeInTheDocument();
        expect(within(await card('Екип')).queryByRole('button')).toBeNull();
    });

    it("are created and renamed; a refusal stays in the dialog, in the server's words", async () => {
        const s = server([]);
        show(view());
        expect(await screen.findByText('No recipient lists yet')).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Recipient list' }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.change(within(dialog).getByRole('textbox', { name: /^Name/ }), { target: { value: ' Leads ' } });
        s.fail.next = 'The workspace already has a recipient list named Leads.';
        await userEvent.click(within(dialog).getByRole('button', { name: 'Create list' }));
        expect(await within(dialog).findByText('The workspace already has a recipient list named Leads.')).toBeInTheDocument();
        s.fail.next = null;
        await userEvent.click(within(dialog).getByRole('button', { name: 'Create list' }));
        expect(await card('Leads')).toBeInTheDocument();
        expect(s.calls.at(-1)).toBe('POST /pm/recipient-lists {"name":"Leads","description":null}');
    });

    it('take a person at once, and lose one when the undo window closes; Undo sends nothing', async () => {
        const s = server([list('1', { name: 'Leads', projectId: 'p-1', memberUserIds: ['u-ana'] })]);
        show(view({ project: { id: 'p-1', name: 'Portal', archived: false } }));
        await userEvent.click(within(await card('Leads')).getByRole('combobox', { name: 'Add a person to Leads' }));
        // Whoever is on the list already is not offered.
        expect(screen.queryByRole('option', { name: 'Ana' })).toBeNull();
        await userEvent.click(await screen.findByRole('option', { name: 'Bob' }));
        const people = async () => within(await card('Leads')).queryAllByRole('listitem').map((li) => li.firstChild?.textContent);
        await waitFor(async () => expect(await people()).toEqual(['Ana', 'Bob']));
        expect(s.calls).toEqual(['PATCH /pm/projects/p-1/recipient-lists/1/members {"add":["u-bob"]}']);

        jest.useFakeTimers();
        const remove = () => fireEvent.click(screen.getByRole('button', { name: 'Remove Bob from Leads' }));
        remove();
        await act(async () => jest.advanceTimersByTimeAsync(200));
        expect(screen.queryByRole('button', { name: 'Remove Bob from Leads' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
        await act(async () => jest.advanceTimersByTimeAsync(6_000));
        expect(s.calls).toHaveLength(1);
        remove();
        await act(async () => jest.advanceTimersByTimeAsync(6_000));
        expect(s.calls.at(-1)).toBe('PATCH /pm/projects/p-1/recipient-lists/1/members {"remove":["u-bob"]}');
        expect(screen.queryByRole('button', { name: 'Remove Bob from Leads' })).toBeNull();
    });

    it('are archived and restored', async () => {
        const s = server([list('1', { name: 'Leads' })]);
        show(view());
        await userEvent.click(await screen.findByRole('button', { name: 'Archive Leads' }));
        await userEvent.click(await screen.findByRole('button', { name: 'Restore Leads', hidden: true }));
        expect(await screen.findByRole('button', { name: 'Archive Leads' })).toBeInTheDocument();
        expect(s.calls).toEqual(['POST /pm/recipient-lists/1/archive {"archived":true}', 'POST /pm/recipient-lists/1/archive {"archived":false}']);
    });
});

describe("a recipient list on an item's watchers", () => {
    it('is offered to whoever edits the item, and says whom it left out', async () => {
        const s = server([list('1', { name: 'Leads' })]);
        const { unmount } = show(<WatchersPanel workItemId="w-1" projectId="p-1" canEdit />);
        await userEvent.click(await screen.findByRole('combobox', { name: 'Add a recipient list' }));
        await userEvent.click(await screen.findByRole('option', { name: 'Leads' }));
        await waitFor(() => expect(s.calls).toEqual(['POST /pm/work-items/w-1/watchers/recipient-list {"listId":"1"}']));
        expect(await screen.findByText('Watchers added: 1. People on the list who cannot see this item: 2.')).toBeInTheDocument();
        unmount();
        show(<WatchersPanel workItemId="w-1" projectId="p-1" canEdit={false} />);
        expect(await screen.findByText('Ana')).toBeInTheDocument();
        expect(screen.queryByRole('combobox')).toBeNull();
    });
});
