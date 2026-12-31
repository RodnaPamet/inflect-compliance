/**
 * A PM page's body and its connection (Islestone module A25c; Islestone's
 * decisions 357 to 363, and the module's own read-only view), rendered with a
 * provider that a test drives:
 *
 *   1. Connected with `write`: the live editor, editable, no note.
 *   2. The collaboration server not running: after a few seconds the page as it
 *      was last stored, read-only, with a sentence saying so; the live editor
 *      takes its place when the server is there. An empty document that never
 *      synced is never offered for writing.
 *      A page of another release's schema is shown so too, and says which side
 *      is behind.
 *   3. A connection lost after a sync keeps the editor open for writing.
 *   4. A page the person cannot open (404), and a connection the server closed
 *      for good, say so and show nothing; a page past its size says so.
 *   5. The network, a 5xx and a rate limit are not refusals: the token is asked
 *      for again.
 *   6. A token older than its life is never presented; a lapsed one reattaches
 *      the same document; the server's `access` message makes it read-only.
 *   7. While the workspace may only read the module: the page as last stored, with no
 *      live document asked for; one that was open then stays in view, read-only.
 *   8. The connection is handed up while it is open, and its awareness says when
 *      the tab is idle, for "Here now" (A28c).
 */
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import * as React from 'react';
import type * as Y from 'yjs';

jest.mock('next/dynamic', () => (load: () => Promise<React.ComponentType | { default: React.ComponentType }>) => {
    const Lazy = React.lazy(async () => {
        const m = await load();
        return 'default' in m ? m : { default: m };
    });
    return function Dynamic(props: Record<string, unknown>) {
        return (
            <React.Suspense fallback={null}>
                <Lazy {...props} />
            </React.Suspense>
        );
    };
});

interface Config {
    name: string;
    document: Y.Doc;
    token: () => Promise<string>;
    onAuthenticated: (e: { scope: string }) => void;
    onAuthenticationFailed: (e: { reason: string }) => void;
    onSynced: (e: { state: boolean }) => void;
    onStatus: (e: { status: string }) => void;
    onStateless: (e: { payload: string }) => void;
    onClose: (e: { event: { code: number; reason: string } }) => void;
}
interface FakeProvider {
    config: Config;
    attach: jest.Mock;
    detach: jest.Mock;
    destroy: jest.Mock;
    sendToken: jest.Mock;
    startSync: jest.Mock;
    setAwarenessField: jest.Mock;
}
const mockProviders: FakeProvider[] = [];
const presented: string[] = [];
/** The page schema the server is at, which it states on every document (`schema-revision.ts`); this release's own by default. */
let mockServerSchema: number | undefined;
jest.mock('@hocuspocus/provider', () => ({
    WebSocketStatus: { Connecting: 'connecting', Connected: 'connected', Disconnected: 'disconnected' },
    HocuspocusProvider: class {
        attach = jest.fn();
        detach = jest.fn();
        destroy = jest.fn();
        /** As the provider does: ask for a token and send it; one it cannot get is a failed authentication. */
        sendToken = jest.fn(async () => {
            try {
                presented.push(await this.config.token());
            } catch (err) {
                this.config.onAuthenticationFailed({ reason: `Failed to get token during sendToken(): ${String(err)}` });
            }
        });
        startSync = jest.fn();
        setAwarenessField = jest.fn();
        constructor(public config: Config) {
            jest.requireActual('@/lib/pm/pages/schema-revision').statePageRevision(config.document, mockServerSchema);
            mockProviders.push(this as unknown as FakeProvider);
        }
    },
}));
const mockOpenSocket = { status: 'connected' };
const mockSocket = { acquire: jest.fn(() => mockOpenSocket), release: jest.fn() };
jest.mock('@/lib/pm/collab/shared-socket', () => ({
    acquireCollabSocket: () => mockSocket.acquire(),
    releaseCollabSocket: () => mockSocket.release(),
}));
// The editor itself is `pm-page-editor.test.tsx`.
jest.mock('@/components/pm/pages/editor/PageEditor', () => ({
    __esModule: true,
    default: ({ editable }: { editable: boolean }) => <div data-testid="live" data-editable={String(editable)} />,
}));
/** The workspace may only read the module: its plan has run out. */
let mockModuleReadOnly = false;
jest.mock('@/lib/tenant-context-provider', () => {
    const apiUrl = (path: string) => `/api/t/acme${path}`;
    return { ...jest.requireActual('@/lib/tenant-context-provider'), useTenantApiUrl: () => apiUrl, useModuleIsReadOnly: (module: string) => module === 'PM' && mockModuleReadOnly };
});
let mockStored: { content: Record<string, unknown> | null; contentUpdatedAt: string | null } = { content: null, contentUpdatedAt: null };
const mockContentReads: string[] = [];
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null) => {
        // What the text names is `pm-page-references.test.tsx`.
        if (!path?.endsWith('/content')) return { data: undefined, error: undefined, mutate: jest.fn() };
        mockContentReads.push(path);
        return { data: mockStored, error: undefined, mutate: jest.fn() };
    },
}));

import { PageBody } from '@/components/pm/pages/editor/PageBody';
import { CONNECT_PATIENCE_MS, MINT_RETRY_MS, REOPEN_MS, usePageCollaboration } from '@/components/pm/pages/editor/use-page-collaboration';
import { PRESENCE_IDLE_AFTER_MS } from '@/lib/pm/collab/presence';
import en from '../../messages/en.json';
import { PAGE_SCHEMA_REVISION } from '@/lib/pm/pages/schema';
import { statePageRevision } from '@/lib/pm/pages/schema-revision';

const copy = en.modules.pm.pages.editor;
const TOKEN_URL = '/api/t/acme/pm/pages/pg-1/collaboration-token';

const fetchMock = jest.fn();
let minted = 0;
const answer = (body: unknown, status = 200) => ({ ok: status < 400, status, headers: new Headers(), text: async () => JSON.stringify(body), json: async () => body });
const token = (access: 'write' | 'read' = 'write') => {
    minted += 1;
    return answer({ token: `t${minted}`, documentName: 'ws/page/pg-1', access, expiresInMs: 60_000, refreshInMs: 45_000 });
};

beforeAll(() => {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    Document.prototype.elementFromPoint = () => null;
});
beforeEach(() => {
    jest.useFakeTimers();
    mockProviders.length = 0;
    presented.length = 0;
    mockOpenSocket.status = 'connected';
    mockContentReads.length = 0;
    minted = 0;
    mockSocket.acquire.mockClear();
    mockSocket.release.mockClear();
    mockStored = { content: null, contentUpdatedAt: null };
    mockServerSchema = undefined;
    mockModuleReadOnly = false;
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => token());
    global.fetch = fetchMock as unknown as typeof fetch;
});
afterEach(() => jest.useRealTimers());

const wait = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
/** The token the provider would present, asked for as it asks. */
const tokenOf = async (c: Config): Promise<string> => {
    let presented = '';
    await act(async () => void (presented = await c.token()));
    return presented;
};
const status = () => screen.getByTestId('pm-page-body').dataset.status;

/** The page mounted and its provider opened. */
async function open(): Promise<Config> {
    render(<PageBody pageId="pg-1" projectId={null} comments={{}} />);
    await wait(0);
    return mockProviders[0]!.config;
}
async function connected(scope = 'read-write'): Promise<Config> {
    const c = await open();
    await act(async () => {
        c.onAuthenticated({ scope });
        c.onSynced({ state: true });
    });
    await wait(0);
    return c;
}

describe("a page's body", () => {
    it('connected: the live editor, editable, with nothing to say, on the token it asked for', async () => {
        const c = await connected();
        expect(fetchMock.mock.calls[0]).toEqual([TOKEN_URL, expect.objectContaining({ method: 'POST' })]);
        expect(c.name).toBe('ws/page/pg-1');
        expect(await tokenOf(c)).toBe('t1');
        expect(await tokenOf(c)).toBe('t2');
        expect(screen.getByTestId('live')).toHaveAttribute('data-editable', 'true');
        expect(screen.queryByRole('status')).toBeNull();
        // Refreshed over the open connection before its minute is up.
        await wait(45_000);
        expect(mockProviders[0]!.sendToken).toHaveBeenCalledTimes(1);
        expect(presented).toEqual(['t3']);
        // The stored copy is never read by a page that connected.
        expect(mockContentReads).toEqual([]);
    });

    it('a reader, and a writer the server narrowed, see it read-only and are told', async () => {
        const c = await connected('readonly');
        expect(screen.getByTestId('live')).toHaveAttribute('data-editable', 'false');
        expect(screen.getByRole('status')).toHaveTextContent(copy.status.readOnly);
        await act(async () => c.onStateless({ payload: JSON.stringify({ type: 'access', access: 'write' }) }));
        expect(screen.getByTestId('live')).toHaveAttribute('data-editable', 'true');
        await act(async () => {
            c.onStateless({ payload: JSON.stringify({ type: 'access', access: 'read' }) });
            c.onStateless({ payload: 'not json' });
        });
        expect(screen.getByTestId('live')).toHaveAttribute('data-editable', 'false');
    });

    it('the collaboration server not running: the page as last stored, read-only, saying so, until it is there', async () => {
        mockStored = { content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Ship on Friday' }] }] }, contentUpdatedAt: '2026-12-01T10:00:00.000Z' };
        const c = await open();
        expect(status()).toBe('connecting');
        expect(screen.queryByTestId('live')).toBeNull();
        await act(async () => c.onStatus({ status: 'disconnected' }));
        await wait(CONNECT_PATIENCE_MS);
        expect(status()).toBe('unavailable');
        expect(screen.getByRole('status')).toHaveTextContent(copy.status.unavailable);
        const stored = await screen.findByRole('document', { name: copy.storedAria });
        expect(stored).toHaveTextContent('Ship on Friday');
        expect(stored).toHaveAttribute('contenteditable', 'false');
        expect(screen.queryByTestId('live')).toBeNull();
        expect(mockProviders[0]!.destroy).not.toHaveBeenCalled();

        await act(async () => {
            c.onAuthenticated({ scope: 'read-write' });
            c.onSynced({ state: true });
        });
        await wait(0);
        expect(screen.getByTestId('live')).toHaveAttribute('data-editable', 'true');
        expect(screen.queryByRole('document')).toBeNull();
    });

    it('nothing stored yet: the read-only page says it has no content', async () => {
        await open();
        await wait(CONNECT_PATIENCE_MS);
        await waitFor(() => expect(screen.getByText(en.modules.pm.pages.noContent)).toBeInTheDocument());
    });

    it("what a later release stored is drawn without what this one does not know, and says so, never as an empty page", async () => {
        const text = (words: string, marks?: unknown[]) => ({ type: 'text', text: words, ...(marks && { marks }) });
        const later = { type: 'fromALaterRelease', content: [{ type: 'paragraph', content: [text('Not for this release')] }] };
        mockStored = {
            content: { type: 'doc', content: [later, { type: 'paragraph', content: [text('Ship on '), { type: 'laterChip', attrs: { id: 'x' } }, text('Friday', [{ type: 'laterMark' }, { type: 'bold' }])] }] },
            contentUpdatedAt: '2026-12-01T10:00:00.000Z',
        };
        const { unmount } = render(<PageBody pageId="pg-1" projectId={null} comments={{}} />);
        await wait(CONNECT_PATIENCE_MS);
        const stored = await screen.findByRole('document', { name: copy.storedAria });
        expect(stored.textContent).toBe('Ship on Friday');
        expect(stored.querySelector('strong')).toHaveTextContent('Friday');
        expect(screen.getByText(copy.leftOut)).toBeInTheDocument();
        unmount();

        // Nothing this release could draw: still said.
        mockStored = { content: { type: 'doc', content: [{ type: 'table', content: [later] }] }, contentUpdatedAt: '2026-12-01T10:00:00.000Z' };
        render(<PageBody pageId="pg-1" projectId={null} comments={{}} />);
        await wait(CONNECT_PATIENCE_MS);
        expect(await screen.findByText(copy.leftOut)).toBeInTheDocument();
    });

    it('something stored that cannot be shown is never told as an empty page', async () => {
        mockStored = { content: null, contentUpdatedAt: '2026-12-01T10:00:00.000Z' };
        await open();
        await wait(CONNECT_PATIENCE_MS);
        await waitFor(() => expect(screen.getByText(copy.storedFailed)).toBeInTheDocument());
        expect(screen.queryByText(en.modules.pm.pages.noContent)).toBeNull();
    });

    it('a connection lost after a sync keeps the editor open for writing, and says the changes are kept', async () => {
        const c = await connected();
        await act(async () => c.onStatus({ status: 'disconnected' }));
        expect(status()).toBe('offline');
        expect(screen.getByRole('status')).toHaveTextContent(copy.status.offline);
        expect(screen.getByTestId('live')).toHaveAttribute('data-editable', 'true');
        await act(async () => c.onSynced({ state: true }));
        expect(status()).toBe('connected');
    });

    it("a newer release's page is never offered for writing: as last stored, saying to reload, on a connection kept open", async () => {
        mockStored = { content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Ship on Friday' }] }] }, contentUpdatedAt: '2026-12-01T10:00:00.000Z' };
        const c = await connected();
        expect(screen.getByTestId('live')).toHaveAttribute('data-editable', 'true');
        // The server was released while this tab stood open.
        await act(async () => statePageRevision(c.document, PAGE_SCHEMA_REVISION + 1));
        await wait(0);
        expect(screen.queryByTestId('live')).toBeNull();
        expect(screen.getByRole('status')).toHaveTextContent(copy.status.newerVersion);
        expect(await screen.findByRole('document', { name: copy.storedAria })).toHaveTextContent('Ship on Friday');
        // What this tab had not sent yet still goes.
        expect(mockProviders[0]!.destroy).not.toHaveBeenCalled();
    });

    it('a page the server has not carried to this release yet waits for it, and then opens by itself', async () => {
        mockServerSchema = PAGE_SCHEMA_REVISION - 1;
        const c = await connected();
        expect(screen.queryByTestId('live')).toBeNull();
        expect(screen.getByRole('status')).toHaveTextContent(copy.status.updating);
        await act(async () => statePageRevision(c.document));
        await wait(0);
        expect(screen.getByTestId('live')).toHaveAttribute('data-editable', 'true');
        expect(screen.queryByRole('status')).toBeNull();
    });

    it('a page that is gone (404) and a connection closed for good say so and show nothing', async () => {
        fetchMock.mockImplementation(async () => answer({ error: { message: 'Not found', code: 'NOT_FOUND' } }, 404));
        const { unmount } = render(<PageBody pageId="pg-1" projectId={null} comments={{}} />);
        await wait(0);
        expect(status()).toBe('forbidden');
        expect(mockProviders).toHaveLength(0);
        // Settled: no later timer turns it into something else.
        await wait(CONNECT_PATIENCE_MS + MINT_RETRY_MS);
        expect(status()).toBe('forbidden');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        unmount();

        fetchMock.mockImplementation(async () => token());
        const c = await connected();
        await act(async () => c.onClose({ event: { code: 4403, reason: 'forbidden' } }));
        expect(screen.getByRole('status')).toHaveTextContent(copy.status.forbidden);
        expect(screen.queryByTestId('live')).toBeNull();
        expect(mockProviders[0]!.destroy).toHaveBeenCalled();
        expect(mockSocket.release).toHaveBeenCalledTimes(1);
    });

    it('a module that may only be read: the page as it was last stored, saying so, and no live document asked for', async () => {
        mockModuleReadOnly = true;
        mockStored = { content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Ship on Friday' }] }] }, contentUpdatedAt: '2026-12-01T10:00:00.000Z' };
        render(<PageBody pageId="pg-1" projectId={null} comments={{}} />);
        await wait(CONNECT_PATIENCE_MS + MINT_RETRY_MS);
        expect(await screen.findByRole('document', { name: copy.storedAria })).toHaveTextContent('Ship on Friday');
        expect(screen.getByRole('status')).toHaveTextContent(copy.status.moduleReadOnly);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(mockProviders).toHaveLength(0);
    });

    it('a plan that runs out while the page is open leaves the page in view, read-only, and is no lost access', async () => {
        await connected();
        fetchMock.mockImplementation(async () => answer({ error: { message: 'This module is read-only for this workspace.', code: 'FORBIDDEN', details: { reason: 'MODULE_READ_ONLY' } } }, 403));
        await wait(45_000);
        expect(status()).toBe('moduleReadOnly');
        expect(screen.getByRole('status')).toHaveTextContent(copy.status.moduleReadOnly);
        expect(screen.getByTestId('live')).toHaveAttribute('data-editable', 'false');
        expect(mockProviders[0]!.destroy).toHaveBeenCalled();
    });

    it('a page past its size stays in view, read-only, and says later changes were not saved', async () => {
        const c = await connected();
        await act(async () => c.onClose({ event: { code: 4413, reason: 'page-too-large' } }));
        expect(screen.getByRole('status')).toHaveTextContent(copy.status.tooLarge);
        expect(screen.getByTestId('live')).toHaveAttribute('data-editable', 'false');
    });

    it("keeps which cap a canvas passed (A29b), from the server's message before it closes the document", async () => {
        const { result } = renderHook(() => usePageCollaboration('pg-1'));
        await wait(0);
        const c = mockProviders[0]!.config;
        await act(async () => c.onStateless({ payload: JSON.stringify({ type: 'canvas-full', cap: 'pages', count: 1, limit: 1 }) }));
        expect(result.current.full).toBeNull();
        await act(async () => {
            c.onStateless({ payload: JSON.stringify({ type: 'canvas-full', cap: 'shapes', count: 2_001, limit: 2_000 }) });
            c.onClose({ event: { code: 4413, reason: 'page-too-large' } });
        });
        expect(result.current).toMatchObject({ status: 'tooLarge', full: { cap: 'shapes', count: 2_001, limit: 2_000 } });
    });

    it.each([
        ['the network', async () => Promise.reject(new TypeError('fetch failed'))],
        ['a 503', async () => answer({ error: { message: 'x', code: 'X' } }, 503)],
        ['a rate limit', async () => answer({ error: { message: 'x', code: 'RATE_LIMITED' } }, 429)],
    ])('%s is not a refusal: the page is read-only and the token is asked for again', async (_name, failing) => {
        fetchMock.mockImplementation(failing as never);
        render(<PageBody pageId="pg-1" projectId={null} comments={{}} />);
        await wait(0);
        expect(status()).toBe('unavailable');
        expect(mockProviders).toHaveLength(0);
        fetchMock.mockImplementation(async () => token());
        await wait(MINT_RETRY_MS);
        expect(mockProviders).toHaveLength(1);
    });

    it('a first token older than its life is never presented: a server that comes back later gets a fresh one', async () => {
        mockOpenSocket.status = 'connecting';
        const c = await open();
        await wait(46_000);
        expect(await tokenOf(c)).toBe('t2');
    });

    it('a lapsed token reattaches the same provider and document', async () => {
        const c = await connected();
        const doc = c.document;
        await act(async () => c.onClose({ event: { code: 4401, reason: 'token-expired' } }));
        expect(screen.getByRole('status')).toHaveTextContent(copy.status.reconnecting);
        // Still the page, not writable for the moment.
        expect(screen.getByTestId('live')).toHaveAttribute('data-editable', 'false');
        await wait(0);
        expect(mockProviders).toHaveLength(1);
        expect(presented).toEqual(['t2']);
        expect(mockProviders[0]!.startSync).toHaveBeenCalledTimes(1);
        // Never detached: the provider would ask the server to close the document it opens again.
        expect(mockProviders[0]!.detach).not.toHaveBeenCalled();
        await act(async () => c.onSynced({ state: true }));
        expect(status()).toBe('connected');
        expect(mockProviders[0]!.config.document).toBe(doc);
    });

    it('no token is presented while the socket is down, where the provider would queue it and send it lapsed', async () => {
        const c = await connected();
        mockOpenSocket.status = 'disconnected';
        await act(async () => c.onStatus({ status: 'disconnected' }));
        await wait(5 * 45_000);
        expect(mockProviders[0]!.sendToken).not.toHaveBeenCalled();
        expect(status()).toBe('offline');
        // Lost while the token was being minted: kept back too.
        mockOpenSocket.status = 'connected';
        fetchMock.mockImplementation(async () => {
            mockOpenSocket.status = 'disconnected';
            return token();
        });
        await wait(45_000);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(mockProviders[0]!.sendToken).not.toHaveBeenCalled();
    });

    it.each([
        ['a lapsed token at the connection', 'token-expired', 0],
        ['a server that could not check', 'try-again', REOPEN_MS],
        ['a token the app could not mint', 'Failed to get token during sendToken(): 503', REOPEN_MS],
    ])('%s is not a refusal: the page stays open and is asked for again', async (_name, reason, afterMs) => {
        const c = await connected();
        await act(async () => c.onAuthenticationFailed({ reason }));
        expect(screen.getByTestId('live')).toBeInTheDocument();
        if (afterMs) {
            await wait(afterMs - 1);
            expect(presented).toEqual([]);
        }
        await wait(1);
        expect(presented).toEqual(['t2']);
        expect(mockProviders[0]!.startSync).toHaveBeenCalledTimes(1);
        expect(mockProviders[0]!.destroy).not.toHaveBeenCalled();
        // Said again at once: not asked in a loop.
        await act(async () => c.onAuthenticationFailed({ reason }));
        await wait(REOPEN_MS - 1);
        expect(presented).toHaveLength(1);
        await wait(1);
        expect(presented).toHaveLength(2);
    });

    it('the app away while the server asks for a token: the person writes on, and it is asked until it answers', async () => {
        const c = await connected();
        fetchMock.mockImplementation(async () => Promise.reject(new TypeError('fetch failed')));
        await act(async () => c.onClose({ event: { code: 1000, reason: 'try-again' } }));
        await wait(REOPEN_MS);
        expect(status()).toBe('offline');
        expect(screen.getByTestId('live')).toHaveAttribute('data-editable', 'true');
        await wait(2 * MINT_RETRY_MS);
        expect(presented).toEqual([]);
        fetchMock.mockImplementation(async () => token());
        await wait(MINT_RETRY_MS);
        expect(presented).toEqual(['t2']);
        await act(async () => c.onSynced({ state: true }));
        expect(status()).toBe('connected');
    });

    it('refused for good at the connection: closed, saying so', async () => {
        const c = await connected();
        await act(async () => c.onAuthenticationFailed({ reason: 'permission-denied' }));
        expect(status()).toBe('forbidden');
        expect(mockProviders[0]!.destroy).toHaveBeenCalledTimes(1);
    });

    it('hands its connection up while it is open, and says in its awareness when the tab is idle', async () => {
        const handed: unknown[] = [];
        const onProvider = (p: unknown) => void handed.push(p);
        const { unmount } = render(<PageBody pageId="pg-1" projectId={null} comments={{}} onProvider={onProvider} />);
        await wait(0);
        // Nobody is "here" before the server has let the person in.
        expect(handed.filter(Boolean)).toEqual([]);
        const [provider] = mockProviders;
        await act(async () => {
            provider!.config.onAuthenticated({ scope: 'read-write' });
            provider!.config.onSynced({ state: true });
        });
        expect(handed.at(-1)).toBe(provider);
        const hidden = jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        act(() => void document.dispatchEvent(new Event('visibilitychange')));
        await wait(PRESENCE_IDLE_AFTER_MS);
        hidden.mockRestore();
        act(() => void document.dispatchEvent(new Event('visibilitychange')));
        expect(provider!.setAwarenessField.mock.calls).toEqual([['idle', false], ['idle', true], ['idle', false]]);
        unmount();
        expect(handed.at(-1)).toBeNull();
    });

    it('leaving the page gives the socket back and closes the document', async () => {
        render(<PageBody pageId="pg-1" projectId={null} comments={{}} />).unmount();
        await wait(0);
        // Left before the token came: nothing was opened.
        expect(mockProviders).toHaveLength(0);
        const { unmount } = render(<PageBody pageId="pg-1" projectId={null} comments={{}} />);
        await wait(0);
        unmount();
        expect(mockProviders[0]!.destroy).toHaveBeenCalledTimes(1);
        expect(mockSocket.release).toHaveBeenCalledTimes(1);
    });
});
