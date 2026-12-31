/**
 * The live views' work-item handler (Islestone module A28b; ported from
 * Islestone's `tests/unit/work-items/live-work-items.test.ts`, same licensor;
 * its owner decisions 429 to 431): echoes dropped, ids batched for 250 ms into one rows read, a notice
 * for an item this tab is writing held until the write settles, the list
 * route asked where only the server can tell, a part's sections re-read
 * after 500 ms, a `resync` spread over 2 seconds, and nothing read for a
 * project no mounted view may hold.
 */
import { enqueueItemWrite } from '@/components/pm/work-items/data/item-write-queue';
import type { WorkItemListFilters } from '@/components/pm/work-items/data/list-filters';
import { hearWorkItemNotice, PART_DEBOUNCE_MS, resetLiveWorkItemsForTests, ROW_BATCH_MS, type LiveEnv } from '@/components/pm/work-items/data/live-work-items';
import { registerWorkItemList, registerWorkItemRefs } from '@/components/pm/work-items/data/work-item-cache';
import type { ChangeNotice } from '@/lib/pm/live/notice-schema';
import type { WorkItemPage, WorkItemRow } from '@/lib/pm/work-items/types';

function row(id: string, over: Partial<WorkItemRow> = {}): WorkItemRow {
    return {
        id,
        key: id,
        number: 1,
        title: id,
        projectId: 'p1',
        teamId: 't1',
        typeId: 'ty1',
        stateId: 'todo',
        stateCategory: 'UNSTARTED',
        priority: 'NONE',
        assigneeId: null,
        createdByUserId: 'u-ada',
        parentId: null,
        cycleId: null,
        milestoneId: null,
        sortKey: 'm',
        startDate: null,
        dueDate: null,
        version: 1,
        labelIds: [],
        customFields: {},
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-01T00:00:00.000Z',
        ...over,
    };
}

const ids = (pages: WorkItemPage[]) => pages.flatMap((p) => p.items.map((r) => r.id));

interface Mounted {
    pages: WorkItemPage[];
    revalidate: jest.Mock;
    unregister: () => void;
}

const mounted: Mounted[] = [];

function mountList(filters: WorkItemListFilters, rows: WorkItemRow[]): Mounted {
    const m: Mounted = { pages: [{ items: rows, pageInfo: { hasNextPage: false } }], revalidate: jest.fn(), unregister: () => undefined };
    m.unregister = registerWorkItemList({
        filters,
        path: '/pm/work-items',
        pages: () => m.pages,
        update: (fn) => {
            m.pages = fn(m.pages);
        },
        revalidate: m.revalidate,
    });
    mounted.push(m);
    return m;
}

let get: jest.Mock;
let mutate: jest.Mock;
let cacheData: Map<string, unknown>;
let env: LiveEnv;
let rowsHeld: Map<string, WorkItemRow | 'none'>;
let listAnswer: (url: string) => WorkItemPage;

const hear = (notice: ChangeNotice) => hearWorkItemNotice({ ...notice } as ChangeNotice, env);

beforeEach(() => {
    jest.useFakeTimers();
    resetLiveWorkItemsForTests();
    rowsHeld = new Map();
    cacheData = new Map();
    listAnswer = () => ({ items: [], pageInfo: { hasNextPage: false } });
    get = jest.fn(async (url: string) => {
        if (url.startsWith('/api/t/acme/pm/work-items/rows?')) {
            const wanted = decodeURIComponent(new URL(url, 'http://x').searchParams.get('ids') ?? '').split(',');
            return {
                rows: wanted.map((id) => {
                    const held = rowsHeld.get(id);
                    return !held || held === 'none' ? { id, access: 'none' } : { ...held, access: 'read' };
                }),
            };
        }
        if (url.startsWith('/api/t/acme/pm/work-items?')) return listAnswer(url);
        throw new Error(`unexpected read ${url}`);
    });
    mutate = jest.fn();
    env = {
        apiUrl: (p) => `/api/t/acme${p}`,
        mutate: mutate as unknown as LiveEnv['mutate'],
        cache: { get: (k: string) => (cacheData.has(k) ? { data: cacheData.get(k) } : undefined), set: jest.fn(), delete: jest.fn(), keys: () => cacheData.keys() } as unknown as LiveEnv['cache'],
        random: () => 0.5,
        get: get as unknown as LiveEnv['get'],
    };
});

afterEach(() => {
    for (const m of mounted.splice(0)) m.unregister();
    resetLiveWorkItemsForTests();
    jest.useRealTimers();
});

const rowsReads = () => get.mock.calls.map(([u]) => String(u)).filter((u) => u.includes('/pm/work-items/rows?'));

describe('workItem notices', () => {
    it('drops an echo: the tab holds the item at the notice\'s version', async () => {
        mountList({ projectId: 'p1' }, [row('a', { version: 2 })]);
        hear({ kind: 'workItem', op: 'upsert', id: 'a', projectId: 'p1', version: 2 });
        await jest.advanceTimersByTimeAsync(ROW_BATCH_MS * 2);
        expect(get).not.toHaveBeenCalled();
    });

    it('collects ids for 250 ms into one rows read and places each row', async () => {
        const list = mountList({ projectId: 'p1', stateId: 'todo' }, [row('a', { sortKey: 'b', version: 1 }), row('b', { sortKey: 'd', version: 1 })]);
        rowsHeld.set('a', row('a', { sortKey: 'b', stateId: 'done', version: 2 }));
        rowsHeld.set('c', row('c', { sortKey: 'c', version: 1 }));
        hear({ kind: 'workItem', op: 'upsert', id: 'a', projectId: 'p1', version: 2 });
        hear({ kind: 'workItem', op: 'upsert', id: 'c', projectId: 'p1', version: 1 });
        await jest.advanceTimersByTimeAsync(ROW_BATCH_MS - 1);
        expect(get).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);
        expect(rowsReads()).toEqual(['/api/t/acme/pm/work-items/rows?ids=a,c']);
        // `a` left the state the list shows; `c` entered at its order.
        expect(ids(list.pages)).toEqual(['c', 'b']);
        expect(list.revalidate).not.toHaveBeenCalled();
    });

    it('reads nothing for a project no mounted view may hold', async () => {
        mountList({ projectId: 'p1' }, [row('a')]);
        hear({ kind: 'workItem', op: 'upsert', id: 'z', projectId: 'p2', version: 1 });
        await jest.advanceTimersByTimeAsync(ROW_BATCH_MS * 2);
        expect(get).not.toHaveBeenCalled();
    });

    it('takes out an item the reader may no longer see, and a deleted one at once', async () => {
        const list = mountList({}, [row('a'), row('b', { sortKey: 'n' })]);
        rowsHeld.set('a', 'none');
        hear({ kind: 'workItem', op: 'upsert', id: 'a', projectId: 'p1', version: 2 });
        await jest.advanceTimersByTimeAsync(ROW_BATCH_MS);
        expect(ids(list.pages)).toEqual(['b']);
        hear({ kind: 'workItem', op: 'delete', id: 'b', projectId: 'p1', version: 3 });
        expect(ids(list.pages)).toEqual([]);
    });

    it('asks the list route with the list\'s own filters and the ids when only the server can tell', async () => {
        const list = mountList({ q: 'boiler' }, [row('a', { sortKey: 'a' })]);
        rowsHeld.set('b', row('b', { sortKey: 'b' }));
        listAnswer = () => ({ items: [row('b', { sortKey: 'b' })], pageInfo: { hasNextPage: false } });
        hear({ kind: 'workItem', op: 'upsert', id: 'b', projectId: 'p1', version: 1 });
        await jest.advanceTimersByTimeAsync(ROW_BATCH_MS);
        const asked = get.mock.calls.map(([u]) => String(u)).find((u) => u.startsWith('/api/t/acme/pm/work-items?'));
        expect(asked).toBeDefined();
        const params = new URL(asked!, 'http://x').searchParams;
        expect(params.get('q')).toBe('boiler');
        expect(params.get('ids')).toBe('b');
        expect(ids(list.pages)).toEqual(['a', 'b']);
    });

    it('holds a notice for an item this tab is writing until the write settles, then judges it again', async () => {
        const list = mountList({}, [row('a', { version: 1 })]);
        let finish!: () => void;
        const write = enqueueItemWrite('a', () => new Promise<void>((resolve) => (finish = resolve)));
        rowsHeld.set('a', row('a', { version: 2, title: 'theirs' }));
        hear({ kind: 'workItem', op: 'upsert', id: 'a', projectId: 'p1', version: 2 });
        await jest.advanceTimersByTimeAsync(ROW_BATCH_MS * 2);
        expect(get).not.toHaveBeenCalled();
        // The write answered with version 2: the notice is now this tab's own echo.
        list.pages = [{ items: [row('a', { version: 2, title: 'mine' })], pageInfo: { hasNextPage: false } }];
        finish();
        await write;
        await jest.advanceTimersByTimeAsync(ROW_BATCH_MS * 2);
        expect(get).not.toHaveBeenCalled();
        expect(list.pages[0]!.items[0]!.title).toBe('mine');
    });

    it('reads a mounted detail again when the notice is newer, and a page\'s chips that hold the item', async () => {
        cacheData.set('/api/t/acme/pm/work-items/a', { ...row('a', { version: 1 }) });
        const refs = jest.fn();
        const unregister = registerWorkItemRefs({ holds: (id) => id === 'a', revalidate: refs });
        hear({ kind: 'workItem', op: 'upsert', id: 'a', projectId: 'p1', version: 2 });
        await jest.advanceTimersByTimeAsync(ROW_BATCH_MS);
        unregister();
        expect(mutate).toHaveBeenCalledWith('/api/t/acme/pm/work-items/a');
        expect(refs).toHaveBeenCalledTimes(1);
    });
});

describe('other notices', () => {
    it('a part re-reads the detail\'s sections after 500 ms, once for a burst', async () => {
        hear({ kind: 'workItemPart', id: 'a', projectId: 'p1', part: 'comments' });
        hear({ kind: 'workItemPart', id: 'a', projectId: 'p1', part: 'comments' });
        await jest.advanceTimersByTimeAsync(PART_DEBOUNCE_MS - 1);
        expect(mutate).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);
        expect(mutate.mock.calls.map(([k]) => k)).toEqual(['/api/t/acme/pm/work-items/a/comments', '/api/t/acme/pm/work-items/a/activity']);
    });

    it('labels changed read the row even at the same version, and its open detail', async () => {
        const list = mountList({}, [row('a', { version: 2 })]);
        rowsHeld.set('a', row('a', { version: 2, labelIds: ['l1'] }));
        cacheData.set('/api/t/acme/pm/work-items/a', { ...row('a', { version: 2 }) });
        hear({ kind: 'workItemPart', id: 'a', projectId: 'p1', part: 'labels' });
        await jest.advanceTimersByTimeAsync(PART_DEBOUNCE_MS);
        expect(list.pages[0]!.items[0]!.labelIds).toEqual(['l1']);
        expect(mutate).toHaveBeenCalledWith('/api/t/acme/pm/work-items/a');
    });

    it("an agent's step reads the row, its open detail and session, and moves it between the lists it filters (6.3b)", async () => {
        const at = (status: 'ACTIVE' | 'AWAITING_INPUT') => row('a', { version: 2, delegate: { agentId: 'ag-1', name: 'Nightly', status } });
        const everywhere = mountList({}, [at('ACTIVE')]);
        const nobodys = mountList({ delegate: 'none' }, [row('a', { version: 2, delegate: null })]);
        const asks = mountList({ agentAsks: 'me', order: 'asked' }, []);
        const other = mountList({ delegate: 'ag-2' }, []);
        rowsHeld.set('a', at('AWAITING_INPUT'));
        listAnswer = () => ({ items: [at('AWAITING_INPUT')], pageInfo: { hasNextPage: false } });
        cacheData.set('/api/t/acme/pm/work-items/a', { ...at('ACTIVE') });
        hear({ kind: 'workItemPart', id: 'a', projectId: 'p1', part: 'delegate' });
        await jest.advanceTimersByTimeAsync(PART_DEBOUNCE_MS);
        expect(everywhere.pages[0]!.items[0]!.delegate).toEqual({ agentId: 'ag-1', name: 'Nightly', status: 'AWAITING_INPUT' });
        expect(ids(nobodys.pages)).toEqual([]);
        expect(ids(other.pages)).toEqual([]);
        // The server says whom it asks; its place among the questions is the server's too.
        expect(get.mock.calls.map(([u]) => String(u)).filter((u) => u.includes('agentAsks=me'))).toHaveLength(1);
        expect(asks.revalidate).toHaveBeenCalledTimes(1);
        const read = mutate.mock.calls.map(([k]) => k);
        for (const section of ['', '/delegate', '/activity']) expect(read).toContain(`/api/t/acme/pm/work-items/a${section}`);
    });

    it("reads the filter's agents again only for one it does not offer yet (6.3b)", async () => {
        const inUse = '/api/t/acme/pm/delegates/in-use';
        mountList({}, [row('a', { version: 2 })]);
        cacheData.set(inUse, { items: [{ id: 'ag-1', name: 'Nightly' }] });
        const step = async (agentId: string) => {
            rowsHeld.set('a', row('a', { version: 2, delegate: { agentId, name: agentId, status: 'PENDING' } }));
            hear({ kind: 'workItemPart', id: 'a', projectId: 'p1', part: 'delegate' });
            await jest.advanceTimersByTimeAsync(PART_DEBOUNCE_MS);
            return mutate.mock.calls.filter(([k]) => k === inUse).length;
        };
        expect(await step('ag-1')).toBe(0);
        expect(await step('ag-2')).toBe(1);
    });

    it('an order change reads the row even at the same version', async () => {
        const list = mountList({}, [row('a', { sortKey: 'a', version: 2 }), row('b', { sortKey: 'b' })]);
        rowsHeld.set('a', row('a', { sortKey: 'c', version: 2 }));
        hear({ kind: 'workItemOrder', id: 'a', projectId: 'p1' });
        await jest.advanceTimersByTimeAsync(ROW_BATCH_MS);
        expect(ids(list.pages)).toEqual(['b', 'a']);
    });

    it('a resync re-reads the lists that may hold the project, spread over 2 seconds', async () => {
        const mine = mountList({ projectId: 'p1' }, []);
        const other = mountList({ projectId: 'p2' }, []);
        hear({ kind: 'resync', projectId: 'p1' });
        await jest.advanceTimersByTimeAsync(999);
        expect(mine.revalidate).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);
        expect(mine.revalidate).toHaveBeenCalledTimes(1);
        expect(other.revalidate).not.toHaveBeenCalled();
    });

    it('a cycle\'s change re-reads the lists filtered by cycle', () => {
        const byCycle = mountList({ cycleId: 'current' }, []);
        const all = mountList({}, []);
        hear({ kind: 'cycle', op: 'upsert', id: 'c1' });
        expect(byCycle.revalidate).toHaveBeenCalledTimes(1);
        expect(all.revalidate).not.toHaveBeenCalled();
    });
});
