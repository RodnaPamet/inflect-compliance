/**
 * The PM Inbox in the browser (Islestone module A12f; Islestone's
 * `tests/rendered/inbox.test.tsx`, same licensor; its owner decision 134),
 * with the copy of both languages over the real reads and writes (only
 * `fetch` is a stand-in): the views and one kind alone, a row worded in the
 * reader's language, opened, read, marked Done behind the undo toast and put
 * back, the keys that work only in the list, the next page, and the count
 * beside the Inbox in the module's rail.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
const mockPush = jest.fn();
const mockReplace = jest.fn();
jest.mock('next/navigation', () => {
    const router = { push: (...a: unknown[]) => mockPush(...a), replace: (...a: unknown[]) => mockReplace(...a), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() };
    return { useParams: () => ({ tenantSlug: 'acme' }), useRouter: () => router, usePathname: () => '/t/acme/pm/inbox', useSearchParams: () => new URLSearchParams() };
});

import { InboxView } from '@/components/pm/inbox/InboxView';
import { ModuleSidebar } from '@/components/modules/ModuleNavigation';
import { PM_MANIFEST } from '@/lib/modules/pm/manifest';
import { __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';
import { KeyboardShortcutProvider } from '@/lib/hooks/use-keyboard-shortcut';
import type { InboxPageData, InboxRowData } from '@/lib/modules/pm/inbox';
import type { PreferenceType } from '@/lib/modules/pm/notification-preferences';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { TenantProvider } from '@/lib/tenant-context-provider';

const row = (id: string, over: Partial<InboxRowData> = {}): InboxRowData => ({
    id,
    type: 'PM_WORK_ITEM_ASSIGNED',
    title: 'You were assigned a work item',
    message: `[INB-${id}] Write the brief is now yours.`,
    read: false,
    archivedAt: null,
    linkUrl: `/t/acme/pm/work-items/INB-${id}`,
    createdAt: '2027-01-04T09:00:00.000Z',
    ...over,
});
const mention = row('9', { type: 'PM_WORK_ITEM_MENTIONED', title: 'You were mentioned', message: 'Bob mentioned you in a comment on [INB-9] Write the brief.' });

/** A small server: the caller's rows, their writes, and every request it saw. */
function server(rows: InboxRowData[], pageSize = 50) {
    const calls: string[] = [];
    const fail = { next: null as string | null };
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input).replace(/^.*\/api\/t\/acme/, 'http://x'));
        const method = init?.method ?? 'GET';
        if (method !== 'GET') calls.push(`${method} ${url.pathname} ${init?.body ?? ''}`.trim());
        const unread = rows.filter((r) => !r.read && !r.archivedAt).length;
        let status = 200;
        let body: unknown;
        if (method !== 'GET' && fail.next) {
            status = 403;
            body = { error: { code: 'FORBIDDEN', message: fail.next } };
        } else if (method === 'PATCH') {
            const change = JSON.parse(String(init!.body)) as { read?: boolean; done?: boolean };
            const hit = rows.find((r) => r.id === url.pathname.split('/').pop())!;
            if (change.read !== undefined) hit.read = change.read;
            if (change.done !== undefined) Object.assign(hit, { archivedAt: change.done ? '2027-01-04T10:00:00.000Z' : null, read: change.done || hit.read });
            body = { updated: 1 };
        } else if (method === 'POST') {
            for (const r of rows) r.read = true;
            body = { updated: unread };
        } else if (url.pathname === '/pm/inbox/unread-count') {
            body = { count: unread };
        } else if (url.pathname === '/pm/inbox') {
            const view = url.searchParams.get('view');
            const type = url.searchParams.get('type');
            const all = rows.filter((r) => (view === 'done' ? r.archivedAt : !r.archivedAt && (view === 'all' || !r.read)) && (!type || r.type === type));
            const from = Number(url.searchParams.get('cursor') ?? 0);
            const next = from + pageSize;
            body = { items: all.slice(from, next), pageInfo: all.length > next ? { hasNextPage: true, nextCursor: String(next) } : { hasNextPage: false }, unreadCount: unread } satisfies InboxPageData;
        } else {
            status = 404;
            body = { error: { code: 'NOT_FOUND', message: 'none' } };
        }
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
const inbox = (type: PreferenceType | null = null) => <InboxView title="Inbox" initialType={type} />;
const listed = () => screen.queryAllByTestId('pm-inbox-row').map((r) => r.querySelector('button')!.textContent);

beforeEach(() => {
    mockLocale = 'en';
    mockPush.mockClear();
    mockReplace.mockClear();
    __resetPendingUndoToastsForTest();
});
afterEach(() => {
    jest.useRealTimers();
});

describe('the PM Inbox', () => {
    it('lists what is unread with the count, with no axe violations', async () => {
        server([row('1'), row('2', { read: true }), mention]);
        const { container } = show(inbox());
        await waitFor(() => expect(listed()).toHaveLength(2));
        expect(screen.getByRole('radio', { name: 'Unread (2)' })).toBeChecked();
        expect(screen.getByRole('link', { name: 'Notification preferences' })).toHaveAttribute('href', '/t/acme/pm/inbox/notification-preferences');
        expect(await axe(container)).toHaveNoViolations();
    });

    it("words a row in the reader's language", async () => {
        mockLocale = 'bg';
        server([row('1')]);
        show(inbox());
        await waitFor(() => expect(listed()[0]).toMatch(/Възложен ви е работен елемент/));
        expect(screen.getByRole('button', { name: /^Отбелязване като готово: / })).toHaveTextContent('Готово');
    });

    it('opens "Mentioned you" as a list of its own, and keeps the kind in the address', async () => {
        server([row('1'), mention]);
        show(inbox('PM_WORK_ITEM_MENTIONED'));
        await waitFor(() => expect(listed()).toHaveLength(1));
        expect(listed()[0]).toMatch(/Bob mentioned you/);
        const filter = screen.getByRole('combobox', { name: 'Kind of notification' });
        expect(filter).toHaveTextContent('Mentioned you');
        fireEvent.click(filter);
        fireEvent.click(await screen.findByRole('option', { name: 'Every kind' }));
        await waitFor(() => expect(listed()).toHaveLength(2));
        expect(mockReplace).toHaveBeenCalledWith('/t/acme/pm/inbox', { scroll: false });
    });

    it('opening a row reads it and follows its link; every row can be read at once', async () => {
        const { calls } = server([row('1'), row('2')]);
        show(inbox());
        await waitFor(() => expect(listed()).toHaveLength(2));
        fireEvent.click(screen.getAllByTestId('pm-inbox-row')[0]!.querySelector('button')!);
        expect(mockPush).toHaveBeenCalledWith('/t/acme/pm/work-items/INB-1');
        await waitFor(() => expect(listed()).toHaveLength(1));
        fireEvent.click(screen.getByRole('button', { name: 'Mark all read' }));
        expect(await screen.findByText('Nothing unread')).toBeInTheDocument();
        expect(calls).toEqual(['PATCH /pm/inbox/1 {"read":true}', 'POST /pm/inbox/mark-all-read']);
        expect(screen.queryByRole('button', { name: 'Mark all read' })).toBeNull();
    });

    it('Done leaves the list at once and is sent when the undo window closes; Undo sends nothing', async () => {
        jest.useFakeTimers();
        const { calls } = server([row('1'), row('2')]);
        show(inbox());
        await act(async () => jest.advanceTimersByTimeAsync(50));
        expect(listed()).toHaveLength(2);
        fireEvent.click(screen.getByRole('button', { name: /^Mark as done: \[INB-1\]/ }));
        expect(listed()).toHaveLength(1);
        await act(async () => jest.advanceTimersByTimeAsync(200));
        fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
        await act(async () => jest.advanceTimersByTimeAsync(50));
        expect(listed()).toHaveLength(2);
        await act(async () => jest.advanceTimersByTimeAsync(6_000));
        expect(calls).toEqual([]);

        fireEvent.click(screen.getByRole('button', { name: /^Mark as done: \[INB-1\]/ }));
        await act(async () => jest.advanceTimersByTimeAsync(6_000));
        expect(calls).toEqual(['PATCH /pm/inbox/1 {"done":true}']);
        expect(listed()).toHaveLength(1);
        fireEvent.click(screen.getByRole('radio', { name: 'Done' }));
        await act(async () => jest.advanceTimersByTimeAsync(200));
        expect(screen.getByRole('button', { name: /^Move to Inbox: \[INB-1\]/ })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^Mark (?:un)?read: / })).toBeNull();
    });

    it("a refused write puts the row back, in the server's words", async () => {
        const s = server([row('1')]);
        s.fail.next = 'You are no longer a member of this tenant.';
        show(inbox());
        await waitFor(() => expect(listed()).toHaveLength(1));
        fireEvent.click(screen.getByRole('button', { name: /^Mark read: / }));
        expect(await screen.findByText('You are no longer a member of this tenant.')).toBeInTheDocument();
        await waitFor(() => expect(screen.getByTestId('pm-inbox-row')).toHaveAttribute('data-read', 'false'));
    });

    it('J, K and U work while focus is in the list, and nowhere else', async () => {
        const { calls } = server([row('1'), row('2')]);
        show(inbox());
        await waitFor(() => expect(listed()).toHaveLength(2));
        fireEvent.keyDown(document.body, { key: 'u' });
        const buttons = screen.getAllByTestId('pm-inbox-row').map((r) => r.querySelector('button')!);
        act(() => buttons[0]!.focus());
        fireEvent.keyDown(buttons[0]!, { key: 'j' });
        expect(buttons[1]).toHaveFocus();
        fireEvent.keyDown(buttons[1]!, { key: 'k' });
        expect(buttons[0]).toHaveFocus();
        expect(calls).toEqual([]);
        fireEvent.keyDown(buttons[0]!, { key: 'u' });
        await waitFor(() => expect(calls).toEqual(['PATCH /pm/inbox/1 {"read":true}']));
    });

    it('loads the next page on request', async () => {
        server([row('1'), row('2'), row('3')], 2);
        show(inbox());
        await waitFor(() => expect(listed()).toHaveLength(2));
        fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
        await waitFor(() => expect(listed()).toHaveLength(3));
        expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    });
});

describe("the signs in the module's rail", () => {
    it('are one for each page, and none is the stand-in of a page without one', async () => {
        server([]);
        show(<ModuleSidebar />);
        await act(async () => {});
        const signs = PM_MANIFEST.navigation.map(({ href }) => {
            // The switcher above leads to the module's first page too.
            const link = [...document.querySelectorAll(`a[href="/t/acme/${href}"]`)].at(-1);
            return [href, link?.querySelector('svg')?.innerHTML ?? 'not in the menu'] as const;
        });
        expect(signs.length).toBeGreaterThan(10);
        const shared = signs.filter(([, sign]) => signs.filter(([, other]) => other === sign).length > 1).map(([href]) => href);
        expect(shared).toEqual([]);
        expect(signs.filter(([, sign]) => sign === 'not in the menu')).toEqual([]);
    });
});

describe("the count in the module's rail", () => {
    it('stands beside the Inbox, says what it counts, and is absent at zero', async () => {
        server([row('1'), row('2')]);
        const { unmount } = show(<ModuleSidebar />);
        const link = screen.getByRole('link', { name: /^Inbox/ });
        expect(await within(link).findByText('2')).toBeInTheDocument();
        expect(within(link).getByLabelText('Unread notifications in the Inbox')).toHaveTextContent('2');
        unmount();
        server([]);
        show(<ModuleSidebar />);
        await act(async () => {});
        expect(screen.getByRole('link', { name: 'Inbox' })).toBeInTheDocument();
    });
});
