/**
 * CRM's inbox (Inflect Business P08.2b), rendered over three conversations
 * from two team mailboxes.
 *
 *   1. The list reads ONE path for the view and the mailbox in the URL; a
 *      view changes the path and the URL, and private review is offered only
 *      to a reviewer of private mail.
 *   2. The conversation sheet offers exactly what the server's read allows
 *      (`can`): taking, handing back, linking, closing, sharing, replying,
 *      and on each reply withdrawing or recording what became of it. Every
 *      command names the version read.
 *   3. The reply box sends the text with one command id, keeps it for a
 *      retry of the same text and takes a new one when the text changes.
 *   4. The pure parts: the URL's view, the API path, the command id.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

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
    usePathname: () => '/t/acme/crm/inbox',
    useSearchParams: () => new URLSearchParams(window.location.search),
}));

jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme', userId: 'u-ana' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

jest.mock('@/components/ui/user-combobox', () => ({
    useTenantMembers: () => ({ data: [{ id: 'u-ana', name: 'Ana Petrova', email: 'ana@example.test' }] }),
    UserCombobox: ({ id }: { id: string }) => <span data-testid={id} />,
}));

const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), message: jest.fn(), dismiss: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToast: () => mockToast,
}));

/** What a read of a path returns, every path read, and how many times each was re-read. */
const mockSwrStore = new Map<string, unknown>();
const mockSwrPaths: string[] = [];
const mockRereads: string[] = [];
jest.mock('@/lib/hooks/use-tenant-swr', () => {
    const { useReducer } = jest.requireActual('react') as typeof import('react');
    return {
        useTenantSWR: (path: string | null, options?: { fallbackData?: unknown }) => {
            const [, reread] = useReducer((n: number) => n + 1, 0);
            if (path) mockSwrPaths.push(path);
            return {
                data: path && mockSwrStore.has(path) ? mockSwrStore.get(path) : options?.fallbackData,
                error: undefined,
                isLoading: false,
                isValidating: false,
                mutate: () => {
                    if (path) mockRereads.push(path);
                    reread();
                    return Promise.resolve();
                },
            };
        },
    };
});

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { InboxClient } from '@/app/t/[tenantSlug]/(app)/crm/inbox/InboxClient';
import { ThreadSheet } from '@/app/t/[tenantSlug]/(app)/crm/inbox/ThreadSheet';
import { ReplyComposer } from '@/app/t/[tenantSlug]/(app)/crm/inbox/ReplyComposer';
import { buildCrmInboxFilters } from '@/app/t/[tenantSlug]/(app)/crm/inbox/filter-defs';
import {
    inboxListPath,
    inboxViewOf,
    inboxViewsFor,
    newReplyCommandId,
    type CrmMailReplyRow,
    type CrmMailThreadCanRow,
    type CrmMailThreadDetailRow,
    type CrmMailThreadRow,
} from '@/app/t/[tenantSlug]/(app)/crm/inbox/inbox-ui';

function thread(id: string, over: Partial<CrmMailThreadRow> = {}): CrmMailThreadRow {
    return {
        id,
        connectionId: 'box-sales',
        connectionLabel: 'Sales',
        connectionRevoked: false,
        subject: `Order ${id}`,
        visibility: 'SHARED',
        privateReason: null,
        status: 'OPEN',
        assigneeUserId: null,
        account: null,
        person: null,
        linkedOutOfSight: false,
        linkedAt: null,
        linkedByMember: false,
        sharedAt: null,
        closedAt: null,
        firstMessageAt: '2026-12-15T08:00:00.000Z',
        lastMessageAt: '2026-12-16T08:00:00.000Z',
        lastInboundAt: '2026-12-16T08:00:00.000Z',
        messageCount: 2,
        version: 3,
        ...over,
    };
}

const NONE: CrmMailThreadCanRow = { take: false, assignOthers: false, link: false, unlink: false, close: false, reopen: false, share: false, reply: false };

function reply(id: string, over: Partial<CrmMailReplyRow> = {}): CrmMailReplyRow {
    return {
        id,
        threadId: 'm1',
        status: 'QUEUED',
        outcomeCode: null,
        recipient: 'buyer@example.test',
        subject: 'Re: Order m1',
        body: 'We can deliver on Monday.',
        bodyRemovedAt: null,
        authorUserId: 'u-ana',
        createdAt: '2026-12-16T09:00:00.000Z',
        sendingAt: null,
        settledAt: null,
        deliveryState: null,
        deliveryCheckedAt: null,
        cancelledByUserId: null,
        resolvedByUserId: null,
        resolvedAt: null,
        version: 1,
        can: { cancel: false, resolve: false },
        ...over,
    };
}

function detail(over: Partial<CrmMailThreadDetailRow> = {}): CrmMailThreadDetailRow {
    return {
        ...thread('m1'),
        messages: [
            {
                id: 'msg-1',
                direction: 'INBOUND',
                sender: 'buyer@example.test',
                recipients: ['sales@seller.test'],
                subject: 'Order m1',
                body: 'Can you deliver next week?',
                bodyRemovedAt: null,
                sentAt: '2026-12-15T08:00:00.000Z',
            },
        ],
        messagesTruncated: false,
        replies: [],
        repliesTruncated: false,
        can: NONE,
        ...over,
    };
}

const ROWS = [thread('m1'), thread('m2', { assigneeUserId: 'u-ana', account: { id: 'acc-1', name: 'Rila Foods' } }), thread('m3', { connectionId: 'box-help', connectionLabel: 'Help' })];
const MAILBOXES = [
    { id: 'box-help', label: 'Help', revoked: false },
    { id: 'box-sales', label: 'Sales', revoked: false },
];
const INBOX_PATH = inboxListPath({ view: 'inbox', connectionId: null });

function renderInbox(over: Partial<React.ComponentProps<typeof InboxClient>> = {}) {
    return render(
        <InboxClient
            initial={{ items: ROWS, nextCursor: null }}
            initialPath={INBOX_PATH}
            initialLocation={{ view: 'inbox', thread: null }}
            initialFilters={{}}
            mailboxes={MAILBOXES}
            reviewer={false}
            {...over}
        />,
    );
}

function jsonResponse(status: number, body: unknown) {
    return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

const originalFetch = global.fetch;
let fetchMock: jest.Mock;
beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    mockSwrStore.clear();
    mockSwrPaths.length = 0;
    mockRereads.length = 0;
    Object.values(mockToast).forEach((f) => f.mockClear());
    window.history.replaceState(null, '', '/t/acme/crm/inbox');
});
afterAll(() => {
    global.fetch = originalFetch;
});

describe('the list', () => {
    it('shows the conversations read from one path, with their mailbox and customer', () => {
        renderInbox();
        const table = screen.getByTestId('crm-inbox-table');
        for (const r of ROWS) expect(within(table).getAllByText(r.subject!).length).toBeGreaterThan(0);
        expect(within(table).getByText('Rila Foods')).toBeInTheDocument();
        expect(new Set(mockSwrPaths)).toEqual(new Set([INBOX_PATH]));
    });

    it('reads another view through its own path, and keeps it in the URL', () => {
        renderInbox();
        mockSwrPaths.length = 0;
        fireEvent.click(document.getElementById('crm-inbox-view-mine')!);
        expect(mockSwrPaths).toContain(inboxListPath({ view: 'mine', connectionId: null }));
        expect(window.location.search).toBe('?view=mine');
        // The page read under the old view is never shown under the new.
        expect(screen.queryByText('Order m1')).toBeNull();
    });

    it('offers private review to a reviewer of private mail only', () => {
        const { unmount } = renderInbox();
        expect(document.getElementById('crm-inbox-view-review')).toBeNull();
        unmount();
        renderInbox({ reviewer: true });
        expect(document.getElementById('crm-inbox-view-review')).not.toBeNull();
    });

    it('reads the mailbox the URL names', () => {
        window.history.replaceState(null, '', '/t/acme/crm/inbox?mailbox=box-help');
        const helpPath = inboxListPath({ view: 'inbox', connectionId: 'box-help' });
        expect(helpPath).toBe('/crm/inbox/threads?view=inbox&connectionId=box-help&limit=50');
        renderInbox({ initialFilters: { mailbox: 'box-help' }, initialPath: helpPath });
        expect(mockSwrPaths).toContain(helpPath);
        expect(mockSwrPaths).not.toContain(INBOX_PATH);
    });

    it('offers the reader’s mailboxes as the filter', () => {
        const t = (key: string) => key;
        const [mailbox] = buildCrmInboxFilters(t, t, MAILBOXES);
        expect(mailbox.key).toBe('mailbox');
        expect(mailbox.options?.map((o) => o.value)).toEqual(['box-help', 'box-sales']);
    });
});

describe('the conversation sheet', () => {
    const renderSheet = (row: CrmMailThreadDetailRow) => {
        mockSwrStore.set(`/crm/inbox/threads/${row.id}`, row);
        const send = jest.fn().mockResolvedValue(true);
        const sendReply = jest.fn().mockResolvedValue(true);
        render(
            <ThreadSheet
                threadId={row.id}
                refreshToken={0}
                memberName={() => 'Ana Petrova'}
                commands={{ send, sendReply, busyId: null }}
                onSettled={() => undefined}
                onClose={() => undefined}
            />,
        );
        return { send, sendReply };
    };

    it('shows the messages, and offers nothing the server does not allow', () => {
        renderSheet(detail());
        expect(screen.getByText('Can you deliver next week?')).toBeInTheDocument();
        for (const id of ['take', 'leave', 'link', 'unlink', 'share', 'close', 'reopen']) {
            expect(document.getElementById(`crm-inbox-sheet-${id}`)).toBeNull();
        }
        expect(document.getElementById('crm-inbox-reply-box')).toBeNull();
        expect(document.getElementById('crm-inbox-reply-unavailable')).not.toBeNull();
    });

    it('takes the conversation and closes it with the version read', () => {
        const { send } = renderSheet(detail({ can: { ...NONE, take: true, close: true, link: true } }));
        fireEvent.click(document.getElementById('crm-inbox-sheet-take')!);
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1', version: 3 }), 'assign', { assigneeUserId: 'u-ana' });
        fireEvent.click(document.getElementById('crm-inbox-sheet-close')!);
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1', version: 3 }), 'close');
    });

    it('hands back a conversation the reader works', () => {
        const { send } = renderSheet(detail({ assigneeUserId: 'u-ana', can: { ...NONE, close: true } }));
        fireEvent.click(document.getElementById('crm-inbox-sheet-leave')!);
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1' }), 'assign', { assigneeUserId: null });
    });

    it('says why a private conversation is private, and lets a reviewer share it', () => {
        const { send } = renderSheet(detail({ visibility: 'PRIVATE', privateReason: 'AMBIGUOUS_SENDER', can: { ...NONE, share: true } }));
        expect(document.getElementById('crm-inbox-sheet-private')!.textContent).toContain('more than one person');
        fireEvent.click(document.getElementById('crm-inbox-sheet-share')!);
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1' }), 'share');
    });

    it('offers the reply box only when the server allows a reply', () => {
        renderSheet(detail({ can: { ...NONE, reply: true } }));
        expect(document.getElementById('crm-inbox-reply-box')).not.toBeNull();
        expect(document.getElementById('crm-inbox-reply-unavailable')).toBeNull();
    });

    it('shows each reply’s fate, and offers withdrawing or resolving only where allowed', () => {
        renderSheet(
            detail({
                replies: [
                    reply('r1', { can: { cancel: true, resolve: false } }),
                    reply('r2', { status: 'UNKNOWN', outcomeCode: 'TIMEOUT', can: { cancel: false, resolve: true } }),
                    reply('r3', { status: 'SUPPRESSED', outcomeCode: 'RECIPIENT_SUPPRESSED' }),
                ],
            }),
        );
        expect(document.getElementById('crm-inbox-reply-r1-cancel')).not.toBeNull();
        expect(document.getElementById('crm-inbox-reply-r1-resolve')).toBeNull();
        expect(document.getElementById('crm-inbox-reply-r2-resolve')).not.toBeNull();
        expect(document.getElementById('crm-inbox-reply-r2')!.textContent).toContain('Unknown whether sent');
        expect(document.getElementById('crm-inbox-reply-r3')!.textContent).toContain('The customer asked not to be written to.');
        expect(document.getElementById('crm-inbox-reply-r3-cancel')).toBeNull();
        expect(document.getElementById('crm-inbox-reply-r3-resolve')).toBeNull();
    });

    it('says when a mailbox keeps no text, or removed it', () => {
        renderSheet(
            detail({
                messages: [
                    { ...detail().messages[0], id: 'a', body: null, bodyRemovedAt: null },
                    { ...detail().messages[0], id: 'b', body: null, bodyRemovedAt: '2026-12-16T10:00:00.000Z' },
                ],
            }),
        );
        expect(screen.getByText('This mailbox keeps no text of its mail.')).toBeInTheDocument();
        expect(screen.getByText(/The text was removed on/)).toBeInTheDocument();
    });
});

describe('the reply box', () => {
    const typeText = (text: string) => fireEvent.change(document.getElementById('crm-inbox-reply-text')!, { target: { value: text } });
    const sendNow = async () => {
        await act(async () => {
            fireEvent.click(document.getElementById('crm-inbox-reply-send')!);
        });
    };
    const bodyOf = (call: number) => JSON.parse(String((fetchMock.mock.calls[call] as [string, RequestInit])[1].body)) as { body: string; commandId: string };

    it('queues the text with one command id, and keeps it for a retry of the same text', async () => {
        const onQueued = jest.fn();
        render(<ReplyComposer threadId="m1" onQueued={onQueued} />);
        typeText('We can deliver on Monday.');
        fetchMock.mockResolvedValueOnce(jsonResponse(503, { error: { code: 'UNAVAILABLE', message: 'Try again.' } }));
        await sendNow();
        expect((fetchMock.mock.calls[0] as [string])[0]).toBe('/api/t/acme/crm/inbox/threads/m1/replies');
        const first = bodyOf(0);
        expect(first.body).toBe('We can deliver on Monday.');
        expect(first.commandId).toMatch(/^rp-/);
        expect(onQueued).not.toHaveBeenCalled();

        fetchMock.mockResolvedValueOnce(jsonResponse(201, { reply: reply('r9'), replayed: false }));
        await sendNow();
        expect(bodyOf(1).commandId).toBe(first.commandId);
        expect(onQueued).toHaveBeenCalledTimes(1);
        expect(mockToast.success).toHaveBeenCalledWith('Reply queued');
        expect((document.getElementById('crm-inbox-reply-text') as HTMLTextAreaElement).value).toBe('');
    });

    it('takes a new command id when the text changes after a try', async () => {
        render(<ReplyComposer threadId="m1" onQueued={() => undefined} />);
        typeText('First words');
        fetchMock.mockResolvedValueOnce(jsonResponse(503, { error: { code: 'UNAVAILABLE', message: 'Try again.' } }));
        await sendNow();
        typeText('Better words');
        fetchMock.mockResolvedValueOnce(jsonResponse(201, { reply: reply('r9'), replayed: false }));
        await sendNow();
        expect(bodyOf(1).commandId).not.toBe(bodyOf(0).commandId);
    });

    it('sends nothing empty', async () => {
        render(<ReplyComposer threadId="m1" onQueued={() => undefined} />);
        typeText('   ');
        await sendNow();
        expect(fetchMock).not.toHaveBeenCalled();
        expect(document.getElementById('crm-inbox-reply-error')!.textContent).toBe('Write the reply first.');
    });
});

describe('the pure parts', () => {
    it('read the view the URL names, never review for anybody but a reviewer', () => {
        expect(inboxViewOf('closed', false)).toBe('closed');
        expect(inboxViewOf('review', false)).toBe('inbox');
        expect(inboxViewOf('review', true)).toBe('review');
        expect(inboxViewOf('nonsense', true)).toBe('inbox');
        expect(inboxViewsFor(false)).not.toContain('review');
        expect(inboxViewsFor(true)).toContain('review');
    });

    it('build the list path and a command id the server accepts', () => {
        expect(inboxListPath({ view: 'all', connectionId: 'box-1' }, 'cur-1')).toBe('/crm/inbox/threads?view=all&connectionId=box-1&limit=50&cursor=cur-1');
        // The server's command key: 8 to 200 letters, digits or . _ : -
        expect(newReplyCommandId()).toMatch(/^[A-Za-z0-9._:-]{8,200}$/);
        expect(newReplyCommandId()).not.toBe(newReplyCommandId());
    });
});
