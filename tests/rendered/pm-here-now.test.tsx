/**
 * "Here now" (Islestone module A28c; Islestone's `here-now.test.tsx`, sub-phase
 * 4.3c, same licensor; its owner decisions 433 to 436):
 *
 *   1. up to five people, then "+N"; each named, with what they are doing on an
 *      item, to hover, focus and a screen reader; an idle person dimmed and said
 *      to be away; nothing while nobody else is here; no axe violations;
 *   2. an item's room: joined with the token the route mints, sending only
 *      `doing` and `idle`, never showing the viewer; left when the view goes; a
 *      refusal leaves it for good, anything else joins again after a pause;
 *   3. a page's row reads the page's own awareness and says only who.
 */
import { act, render, screen, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import * as React from 'react';
import type * as Y from 'yjs';

jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const read = (ns: string, key: string): unknown =>
        `${ns}.${key}`.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), en);
    return {
        useTranslations: (ns: string) => (key: string, params: Record<string, unknown> = {}) =>
            Object.entries(params).reduce((text, [name, value]) => text.split(`{${name}}`).join(String(value)), String(read(ns, key) ?? key)),
        useLocale: () => 'en',
    };
});
/** The workspace may only read the module: its plan has run out. */
let mockModuleReadOnly = false;
jest.mock('@/lib/tenant-context-provider', () => {
    const apiUrl = (path: string) => `/api/t/acme${path}`;
    return { ...jest.requireActual('@/lib/tenant-context-provider'), useTenantApiUrl: () => apiUrl, useCurrentUserId: () => 'me', useModuleIsReadOnly: (module: string) => module === 'PM' && mockModuleReadOnly };
});

interface Config {
    name: string;
    document: Y.Doc;
    token: () => Promise<string>;
    onAuthenticationFailed: (e: { reason: string }) => void;
    onClose: (e: { event: { code: number; reason: string } }) => void;
}
/** The awareness of a fake provider: what this side set, and what a test says others did. */
interface FakeRoom {
    config: Config;
    destroy: jest.Mock;
    sendToken: jest.Mock;
    sent: Record<string, unknown>[];
    awareness: { on: (e: string, f: () => void) => void; off: (e: string, f: () => void) => void; getStates: () => Map<number, Record<string, unknown>>; setLocalState: (s: Record<string, unknown>) => void };
    say: (states: Record<string, unknown>[]) => void;
}
const mockRooms: FakeRoom[] = [];
jest.mock('@hocuspocus/provider', () => ({
    WebSocketStatus: { Connecting: 'connecting', Connected: 'connected', Disconnected: 'disconnected' },
    HocuspocusProvider: class {
        attach = jest.fn();
        destroy = jest.fn();
        sendToken = jest.fn();
        sent: Record<string, unknown>[] = [];
        listeners = new Set<() => void>();
        states = new Map<number, Record<string, unknown>>();
        awareness = {
            on: (_: string, f: () => void) => void this.listeners.add(f),
            off: (_: string, f: () => void) => void this.listeners.delete(f),
            getStates: () => this.states,
            setLocalState: (s: Record<string, unknown>) => void this.sent.push(s),
        };
        say = (states: Record<string, unknown>[]) => {
            this.states = new Map(states.map((s, i) => [i, s]));
            for (const f of this.listeners) f();
        };
        constructor(public config: Config) {
            mockRooms.push(this as unknown as FakeRoom);
        }
    },
}));
const mockOpenSocket = { status: 'connected' };
const mockSocket = { acquire: jest.fn(() => mockOpenSocket), release: jest.fn() };
jest.mock('@/lib/pm/collab/shared-socket', () => ({
    acquireCollabSocket: () => mockSocket.acquire(),
    releaseCollabSocket: () => mockSocket.release(),
}));

import { TooltipProvider } from '@/components/ui/tooltip';
import { HereNow } from '@/components/pm/presence/HereNow';
import ItemHereNow from '@/components/pm/presence/ItemHereNow';
import PageHereNow from '@/components/pm/presence/PageHereNow';
import { REJOIN_MS } from '@/components/pm/presence/use-item-presence';
import { PRESENCE_IDLE_AFTER_MS, type HereNowPerson, type PresenceDoing } from '@/lib/pm/collab/presence';

const person = (userId: string, name: string, extra: Partial<HereNowPerson> = {}): HereNowPerson => ({ userId, name, color: '#000', doing: 'viewing', idle: false, ...extra });
const within1 = () => within(screen.getByRole('group', { name: 'Here now' }));

describe('the row', () => {
    const show = (shown: HereNowPerson[], more: HereNowPerson[] = []) =>
        render(
            <TooltipProvider>
                <HereNow people={{ shown, more }} />
            </TooltipProvider>,
        );

    it('renders nothing while nobody else is here', () => {
        const { container } = show([]);
        expect(container).toBeEmptyDOMElement();
    });

    it('names each person with what they are doing, and an idle one as away and dimmed', async () => {
        const { container } = show([
            person('a', 'Ana Ivanova', { doing: 'editingDescription' }),
            person('b', 'Boris', { doing: 'writingComment' }),
            person('c', 'Cvetan', { idle: true }),
            person('d', ''),
        ]);
        const row = within1();
        expect(row.getAllByRole('img').map((img) => img.getAttribute('aria-label'))).toEqual([
            'Ana Ivanova: Editing the description',
            'Boris: Writing a comment',
            'Cvetan: Viewing (away)',
            'Unnamed person: Viewing',
        ]);
        expect(row.getByRole('img', { name: 'Cvetan: Viewing (away)' })).toHaveClass('opacity-50');
        expect(row.getAllByRole('img').map((img) => img.getAttribute('tabindex'))).toEqual(['0', '0', '0', '0']);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('says only who on a page, and the rest after five as "+N" with their names', () => {
        const shown = ['A', 'B', 'C', 'D', 'E'].map((n) => person(n, n, { doing: null }));
        show(shown, [person('F', 'Fay', { doing: null }), person('G', 'Gus', { doing: null, idle: true })]);
        const row = within1();
        expect(row.getByRole('img', { name: 'A' })).toBeInTheDocument();
        expect(row.getByRole('img', { name: '2 more: Fay, Gus (away)' })).toHaveTextContent('+2');
        expect(row.getAllByRole('img')).toHaveLength(6);
    });
});

describe('an item', () => {
    const fetchMock = jest.fn();
    let minted = 0;
    const answer = (body: unknown, status = 200) => ({ ok: status < 400, status, headers: new Headers(), text: async () => JSON.stringify(body), json: async () => body });
    const token = () => {
        minted += 1;
        return answer({ token: `i1.${minted}`, documentName: 'ws/item/w1', expiresInMs: 60_000, refreshInMs: 45_000 });
    };
    const wait = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
    const view = (doing: PresenceDoing = 'viewing') => (
        <TooltipProvider>
            <ItemHereNow workItemId="w1" doing={doing} />
        </TooltipProvider>
    );
    const ann = { user: { id: 'ann', name: 'Ann', color: '#111111' }, doing: 'writingComment', idle: false };
    const me = { user: { id: 'me', name: 'Me', color: '#222222' }, doing: 'viewing', idle: false };

    beforeEach(() => {
        jest.useFakeTimers();
        mockModuleReadOnly = false;
        mockRooms.length = 0;
        minted = 0;
        mockOpenSocket.status = 'connected';
        mockSocket.acquire.mockClear();
        mockSocket.release.mockClear();
        fetchMock.mockReset();
        fetchMock.mockImplementation(async () => token());
        global.fetch = fetchMock as unknown as typeof fetch;
    });
    afterEach(() => jest.useRealTimers());

    it("joins the item's room with the minted token and shows the others, never the viewer", async () => {
        render(view());
        await wait(0);
        expect(fetchMock.mock.calls.map(([url, init]) => [url, (init as RequestInit).method])).toEqual([['/api/t/acme/pm/work-items/w1/presence-token', 'POST']]);
        expect(mockRooms).toHaveLength(1);
        expect(mockRooms[0]!.config.name).toBe('ws/item/w1');
        expect(await mockRooms[0]!.config.token()).toBe('i1.1');
        act(() => mockRooms[0]!.say([me, ann]));
        expect(within1().getAllByRole('img').map((img) => img.getAttribute('aria-label'))).toEqual(['Ann: Writing a comment']);
        act(() => mockRooms[0]!.say([me]));
        expect(screen.queryByTestId('pm-here-now')).toBeNull();
    });

    it('sends what the person is doing and whether the tab is idle, and nothing else', async () => {
        const { rerender } = render(view());
        await wait(0);
        rerender(view('editingDescription'));
        const hidden = jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        act(() => void document.dispatchEvent(new Event('visibilitychange')));
        await wait(PRESENCE_IDLE_AFTER_MS - 1);
        expect(mockRooms[0]!.sent.at(-1)).toEqual({ doing: 'editingDescription', idle: false });
        await wait(1);
        hidden.mockRestore();
        act(() => void document.dispatchEvent(new Event('visibilitychange')));
        expect(mockRooms[0]!.sent).toEqual([
            { doing: 'viewing', idle: false },
            { doing: 'editingDescription', idle: false },
            { doing: 'editingDescription', idle: true },
            { doing: 'editingDescription', idle: false },
        ]);
        expect(mockRooms).toHaveLength(1);
    });

    it('presents a fresh token over the open socket, and none while it is down', async () => {
        render(view());
        await wait(0);
        await mockRooms[0]!.config.token();
        await wait(45_000);
        expect(mockRooms[0]!.sendToken).toHaveBeenCalledTimes(1);
        expect(await mockRooms[0]!.config.token()).toBe('i1.2');
        mockOpenSocket.status = 'disconnected';
        await wait(45_000);
        expect(mockRooms[0]!.sendToken).toHaveBeenCalledTimes(1);
        expect(minted).toBe(2);
    });

    it('leaves when the view goes, and mints nothing after', async () => {
        const { unmount } = render(view());
        await wait(0);
        unmount();
        expect(mockRooms[0]!.destroy).toHaveBeenCalledTimes(1);
        expect(mockSocket.release).toHaveBeenCalledTimes(1);
        await wait(120_000);
        expect(minted).toBe(1);
    });

    it('a refusal leaves the room for good and shows nobody', async () => {
        render(view());
        await wait(0);
        act(() => mockRooms[0]!.say([me, ann]));
        act(() => mockRooms[0]!.config.onClose({ event: { code: 4403, reason: 'forbidden' } }));
        expect(screen.queryByTestId('pm-here-now')).toBeNull();
        expect(mockSocket.release).toHaveBeenCalledTimes(1);
        await wait(120_000);
        expect(mockRooms).toHaveLength(1);
        expect(minted).toBe(1);
    });

    it('an item the person may not read is asked for once', async () => {
        fetchMock.mockImplementation(async () => answer({ error: { code: 'NOT_FOUND', message: 'Work item not found' } }, 404));
        render(view());
        await wait(120_000);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(mockRooms).toHaveLength(0);
    });

    it('nothing is asked for while the workspace may only read the module', async () => {
        mockModuleReadOnly = true;
        render(view());
        await wait(120_000);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(mockRooms).toHaveLength(0);
    });

    it('a lapse, a rate or an app that does not answer joins again after a pause, with a fresh token', async () => {
        fetchMock.mockImplementationOnce(async () => answer({ error: { code: 'RATE_LIMITED', message: 'Too many' } }, 429));
        render(view());
        await wait(0);
        expect(mockRooms).toHaveLength(0);
        await wait(REJOIN_MS);
        expect(mockRooms).toHaveLength(1);
        act(() => mockRooms[0]!.config.onAuthenticationFailed({ reason: 'token-expired' }));
        expect(mockRooms[0]!.destroy).toHaveBeenCalledTimes(1);
        await wait(REJOIN_MS - 1);
        expect(mockRooms).toHaveLength(1);
        await wait(1);
        expect(mockRooms).toHaveLength(2);
        expect(await mockRooms[1]!.config.token()).toBe('i1.2');
    });

    it('a socket that went down keeps its room: it opens again when the socket returns', async () => {
        render(view());
        await wait(0);
        mockOpenSocket.status = 'disconnected';
        act(() => mockRooms[0]!.config.onClose({ event: { code: 1006, reason: '' } }));
        await wait(REJOIN_MS * 2);
        expect(mockRooms[0]!.destroy).not.toHaveBeenCalled();
        expect(mockRooms).toHaveLength(1);
    });
});

describe('a page', () => {
    it("reads the page's own awareness and says only who is here", () => {
        const { HocuspocusProvider } = jest.requireMock('@hocuspocus/provider') as { HocuspocusProvider: new (c: unknown) => FakeRoom };
        const provider = new HocuspocusProvider({});
        const states = [
            { user: { id: 'me', name: 'Me', color: '#222222' } },
            { user: { id: 'ann', name: 'Ann', color: '#111111' }, idle: true, cursor: { anchor: 1 } },
        ];
        render(
            <TooltipProvider>
                <PageHereNow provider={provider as never} />
            </TooltipProvider>,
        );
        expect(screen.queryByTestId('pm-here-now')).toBeNull();
        act(() => provider.say(states));
        expect(within1().getAllByRole('img').map((img) => img.getAttribute('aria-label'))).toEqual(['Ann (away)']);
    });
});
