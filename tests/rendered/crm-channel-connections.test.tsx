/**
 * CRM's mailboxes and calendars page (Inflect Business P08.1b), rendered over
 * a live mailbox, a paused calendar and a revoked mailbox.
 *
 *   1. The list says each connection's state and the access it uses.
 *   2. A mailbox offers its two switches and no booking; replying waits for
 *      message bodies. A switch sends one change naming the version on
 *      screen, and the server's answer replaces what is shown.
 *   3. A switch the provider could not narrow says so.
 *   4. A stale refusal reloads the connection and asks the person again.
 *   5. Revoking asks first, then sends the version on screen; a grant the
 *      provider did not release is reported.
 *   6. A revoked connection offers nothing to change.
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
    usePathname: () => '/t/acme/admin/crm/channels',
    useSearchParams: () => new URLSearchParams(''),
}));

jest.mock('@/lib/tenant-context-provider', () => {
    const context = { tenantSlug: 'acme', userId: 'u-ana' };
    const href = (path: string) => `/t/acme${path}`;
    const apiUrl = (path: string) => `/api/t/acme${path}`;
    return {
        ...jest.requireActual('@/lib/tenant-context-provider'),
        useTenantContext: () => context,
        useTenantHref: () => href,
        useTenantApiUrl: () => apiUrl,
    };
});

/** What a read of a path returns (else its fallback); `mutate(data)` stores it, `mutate()` counts a reread. */
const mockSwrStore = new Map<string, unknown>();
const mockRereads: string[] = [];
jest.mock('@/lib/hooks/use-tenant-swr', () => {
    const { useReducer } = jest.requireActual('react') as typeof import('react');
    return {
        useTenantSWR: (path: string | null, opts?: { fallbackData?: unknown }) => {
            const [, reread] = useReducer((n: number) => n + 1, 0);
            return {
                data: path && mockSwrStore.has(path) ? mockSwrStore.get(path) : opts?.fallbackData,
                error: undefined,
                isLoading: false,
                isValidating: false,
                mutate: (next?: unknown) => {
                    if (path) {
                        if (next !== undefined) mockSwrStore.set(path, next);
                        else mockRereads.push(path);
                    }
                    reread();
                    return Promise.resolve(next);
                },
            };
        },
    };
});

// The people picker is the shared combobox, tested there: here it shows who is picked.
jest.mock('@/components/ui/user-combobox', () => ({
    UserCombobox: ({ id, selectedIds, disabled }: { id: string; selectedIds: string[]; disabled?: boolean }) => (
        <span data-testid={id} data-disabled={disabled ? 'true' : 'false'}>
            {selectedIds.join(',')}
        </span>
    ),
}));

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { ChannelConnectionsClient } from '@/app/t/[tenantSlug]/(app)/admin/crm/channels/ChannelConnectionsClient';
import { channelPath, type ChannelDetailWire, type ChannelWire } from '@/app/t/[tenantSlug]/(app)/admin/crm/channels/channel-settings-ui';

const AT = '2026-12-17T10:00:00.000Z';
const stamp = { at: AT, byUserId: 'u-ana' };

function view(over: Partial<ChannelWire>): ChannelWire {
    return {
        id: 'ch-1',
        kind: 'MAILBOX',
        provider: 'SYNTHETIC',
        connectionLabel: 'Sales inbox',
        channelAddress: 'sales@example.test',
        scopes: ['MAIL_METADATA'],
        grantedAt: AT,
        content: null,
        reply: null,
        write: null,
        assigneeUserIds: ['u-bo'],
        lastSync: null,
        syncFailureCount: 0,
        syncPaused: null,
        lastCheck: null,
        revoked: null,
        version: 3,
        createdByUserId: 'u-ana',
        createdAt: AT,
        updatedAt: AT,
        ...over,
    } as ChannelWire;
}

function detail(over: Partial<ChannelWire>): ChannelDetailWire {
    const v = view(over);
    const live = v.revoked === null;
    return {
        ...v,
        optIns: v.kind === 'MAILBOX' ? { content: true, reply: true, write: false } : { content: false, reply: false, write: true },
        can: { edit: live, check: live, revoke: live },
    } as ChannelDetailWire;
}

const MAILBOX = view({});
const CALENDAR = view({
    id: 'ch-2',
    kind: 'CALENDAR',
    connectionLabel: 'Demo calendar',
    channelAddress: 'demo@example.test',
    scopes: ['CALENDAR_FREEBUSY'],
    syncPaused: stamp,
});
const OLD = view({ id: 'ch-3', connectionLabel: 'Old inbox', channelAddress: 'old@example.test', scopes: [], revoked: stamp });

function jsonResponse(status: number, body: unknown) {
    return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

const originalFetch = global.fetch;
let fetchMock: jest.Mock;
/** The answers the routes give, in order. */
let answers: Array<() => Promise<Response>>;
const sent = () =>
    (fetchMock.mock.calls as Array<[string, RequestInit]>).map(([url, init]) => ({
        url,
        method: init?.method,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
    }));

beforeEach(() => {
    mockSwrStore.clear();
    mockRereads.length = 0;
    answers = [];
    fetchMock = jest.fn(async () => {
        const next = answers.shift();
        if (!next) throw new Error('no answer left');
        return next();
    });
    global.fetch = fetchMock as unknown as typeof fetch;
});

afterAll(() => {
    global.fetch = originalFetch;
});

async function flush() {
    await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
    });
}

function renderPage(open?: ChannelDetailWire) {
    if (open) mockSwrStore.set(channelPath(open.id), open);
    render(<ChannelConnectionsClient initial={{ connections: [MAILBOX, CALENDAR, OLD], truncated: false }} />);
    if (open) fireEvent.click(document.getElementById(`crm-channels-open-${open.id}`)!);
}

describe('CRM’s mailboxes and calendars', () => {
    it('lists each connection with its state and the access it uses', () => {
        renderPage();
        const rows = within(document.getElementById('crm-channels-connections')!).getAllByRole('listitem');
        expect(rows).toHaveLength(3);
        expect(rows[0].textContent).toContain('Sales inbox');
        expect(rows[0].textContent).toContain('Team mailbox · sales@example.test');
        expect(rows[0].textContent).toContain('Message headers');
        expect(rows[0].textContent).toContain('Connected');
        expect(rows[0].textContent).toContain('Not synchronised yet');
        expect(rows[1].textContent).toContain('Free and busy times');
        expect(rows[1].textContent).toContain('Synchronisation paused');
        expect(rows[2].textContent).toContain('Revoked');
        expect(rows[2].textContent).toContain('Access released');
        expect(rows[2].textContent).not.toContain('Not synchronised yet');
    });

    it('offers a mailbox its two switches, waits for bodies before replies, and sends one change naming the version', async () => {
        renderPage(detail({}));
        const sheet = document.getElementById('crm-channels-sheet')!;
        expect(sheet.querySelector('#crm-channels-optin-write')).toBeNull();
        const content = document.getElementById('crm-channels-optin-content') as HTMLButtonElement;
        const reply = document.getElementById('crm-channels-optin-reply') as HTMLButtonElement;
        expect(content.disabled).toBe(false);
        expect(reply.disabled).toBe(true);

        const after = detail({ content: stamp, scopes: ['MAIL_METADATA', 'MAIL_CONTENT'], version: 4 });
        answers.push(async () => jsonResponse(200, { connection: after, providerNarrowed: null }));
        fireEvent.click(content);
        await flush();

        expect(sent()).toEqual([{ url: '/api/t/acme/admin/crm/channels/ch-1', method: 'PATCH', body: { expectedVersion: 3, content: true } }]);
        expect(document.getElementById('crm-channels-sheet-notice')!.textContent).toBe('Read message bodies and attachments: turned on.');
        expect((document.getElementById('crm-channels-optin-reply') as HTMLButtonElement).disabled).toBe(false);
        expect(document.getElementById('crm-channels-scopes')!.textContent).toBe('Message headers · Message bodies');
        // The list reads again after the change.
        expect(mockRereads).toContain('/admin/crm/channels?includeRevoked=true');
    });

    it('says so when the provider could not narrow the grant', async () => {
        renderPage(detail({ content: stamp, scopes: ['MAIL_METADATA', 'MAIL_CONTENT'] }));
        answers.push(async () => jsonResponse(200, { connection: detail({ version: 4 }), providerNarrowed: false }));
        fireEvent.click(document.getElementById('crm-channels-optin-content')!);
        await flush();
        expect(sent()[0].body).toEqual({ expectedVersion: 3, content: false });
        expect(document.getElementById('crm-channels-sheet-notice')!.textContent).toContain('The provider did not confirm it narrowed the grant');
    });

    it('reloads a connection changed meanwhile and asks the person again', async () => {
        renderPage(detail({}));
        answers.push(async () =>
            jsonResponse(409, { error: { code: 'CONFLICT', message: 'Changed meanwhile.', details: { reason: 'CRM_STALE_VERSION', latestVersion: 5 } } }),
        );
        fireEvent.click(document.getElementById('crm-channels-pause')!);
        await flush();
        expect(sent()[0].body).toEqual({ expectedVersion: 3, syncPaused: true });
        expect(mockRereads).toContain('/admin/crm/channels/ch-1');
        expect(document.getElementById('crm-channels-sheet-notice')!.textContent).toContain('Somebody changed this connection meanwhile');
    });

    it('offers a calendar its booking switch alone and resumes a paused one', async () => {
        renderPage(detail({ ...CALENDAR }));
        const sheet = document.getElementById('crm-channels-sheet')!;
        expect(sheet.querySelector('#crm-channels-optin-content')).toBeNull();
        expect(sheet.querySelector('#crm-channels-optin-reply')).toBeNull();
        expect(sheet.querySelector('#crm-channels-optin-write')).not.toBeNull();
        expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy();
        answers.push(async () => jsonResponse(200, { connection: detail({ ...CALENDAR, syncPaused: null, version: 4 }), providerNarrowed: null }));
        fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
        await flush();
        expect(sent()[0]).toEqual({ url: '/api/t/acme/admin/crm/channels/ch-2', method: 'PATCH', body: { expectedVersion: 3, syncPaused: false } });
        expect(document.getElementById('crm-channels-sheet-notice')!.textContent).toBe('Synchronisation resumed.');
    });

    it('asks before revoking, sends the version on screen and reports a grant the provider did not release', async () => {
        renderPage(detail({}));
        fireEvent.click(document.getElementById('crm-channels-revoke')!);
        await flush();
        expect(sent()).toEqual([]);
        const dialog = screen.getByRole('dialog', { name: 'Revoke this connection?' });
        answers.push(async () => jsonResponse(200, { connection: detail({ revoked: stamp, scopes: [], version: 4 }), providerRevoked: false }));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Revoke access' }));
        await flush();
        expect(sent()).toEqual([{ url: '/api/t/acme/admin/crm/channels/ch-1/revoke', method: 'POST', body: { expectedVersion: 3 } }]);
        expect(document.getElementById('crm-channels-sheet-notice')!.textContent).toContain('The provider did not confirm it released the grant');
        // A revoked connection offers nothing to change.
        expect(document.getElementById('crm-channels-revoke')).toBeNull();
        expect(document.getElementById('crm-channels-optin-content')).toBeNull();
        expect(document.getElementById('crm-channels-people')).toBeNull();
        expect(document.getElementById('crm-channels-sheet-revoked')).not.toBeNull();
    });
});
