/**
 * A PM work-item list asks for its next page while one of its rows moves
 * (Islestone module HN). SWR drops the answer of a read that a change
 * overlapped, so the page asked for never came, and a card dropped after a
 * board column's last loaded card, which waits for that page, left the board.
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { SWRConfig } from 'swr';

jest.mock('next/navigation', () => ({ useParams: () => ({ tenantSlug: 'acme' }), useRouter: () => ({ refresh: jest.fn() }) }));
jest.mock('@/lib/tenant-context-provider', () => {
    const apiUrl = (path: string) => `/api/t/acme${path}`;
    return { useTenantApiUrl: () => apiUrl };
});
const mockGet = jest.fn();
jest.mock('@/lib/api-client', () => ({ ...jest.requireActual('@/lib/api-client'), apiGet: (url: string) => mockGet(url) }));

import { useWorkItemList } from '@/components/pm/work-items/data/use-work-item-list';
import { liveSurfaces } from '@/components/pm/work-items/data/work-item-cache';

const page = (keys: string[], next: string | null) => ({ items: keys.map((key) => ({ id: key, key })), pageInfo: { hasNextPage: next !== null, nextCursor: next } });

const FILTERS = { stateId: 'todo' };
let list: { current: ReturnType<typeof useWorkItemList> };
const rows = () => list.current.items.map((r) => r.key).join(' ');

/** The answers of page two, each held until the test gives it. */
let second: Array<{ resolve: (p: unknown) => void; reject: (e: Error) => void }>;
/** What the server holds on page one. */
let first: string[];

beforeEach(async () => {
    second = [];
    first = ['A-1', 'A-2'];
    mockGet.mockReset();
    mockGet.mockImplementation((url: string) => (url.includes('cursor=') ? new Promise((resolve, reject) => second.push({ resolve, reject })) : Promise.resolve(page(first, 'c2'))));
    list = renderHook(() => useWorkItemList(FILTERS), {
        wrapper: ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>,
    }).result;
    await act(async () => undefined);
    expect(rows()).toBe('A-1 A-2');
});
afterEach(cleanup);

/** A row leaves the list, as a move's answer writes it, while a page is on its way. */
const change = () =>
    act(async () => {
        first = ['A-2'];
        liveSurfaces().lists[0]!.update((pages) => pages.map((p) => ({ ...p, items: p.items.filter((r) => r.id !== 'A-1') })));
    });

it('asks again for a page whose answer a change overlapped', async () => {
    await act(async () => list.current.loadMore());
    expect(second).toHaveLength(1);
    await change();
    await act(async () => second[0]!.resolve(page(['A-3'], null)));
    expect(second).toHaveLength(2);
    await act(async () => second[1]!.resolve(page(['A-3'], null)));
    expect(rows()).toBe('A-2 A-3');
    expect(list.current.hasMore).toBe(false);
});

it('asks once for a page nothing overlapped, and does not press on after a failed one', async () => {
    await act(async () => list.current.loadMore());
    await act(async () => second[0]!.reject(new Error('down')));
    expect(second).toHaveLength(1);
    expect(list.current.error).toBeDefined();
    expect(rows()).toBe('A-1 A-2');
});
