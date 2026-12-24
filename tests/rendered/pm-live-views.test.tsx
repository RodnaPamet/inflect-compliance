/**
 * What the PM module's open views do when somebody else changes something
 * (Islestone module A28b; its owner decisions 429 and 430). Each read hears
 * only the notices of what it shows, and reads itself again once; the shared
 * read hook and the SWR cache are the real ones, the stream is driven by hand.
 */
import { act, cleanup, render, screen } from '@testing-library/react';
import * as React from 'react';
import { SWRConfig } from 'swr';

const mockRefresh = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ refresh: mockRefresh }),
}));
jest.mock('@/lib/tenant-context-provider', () => {
    // One function, as the real hook's memoised one: a new one a render would register the reads again.
    const apiUrl = (path: string) => `/api/t/acme${path}`;
    return { useTenantApiUrl: () => apiUrl };
});
jest.mock('next-intl', () => {
    const t = (key: string) => key;
    return { useTranslations: () => t };
});
const mockGet = jest.fn();
jest.mock('@/lib/api-client', () => ({
    ...jest.requireActual('@/lib/api-client'),
    apiGet: (url: string) => mockGet(url),
}));
const mockToast = { error: jest.fn(), success: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({ useToast: () => mockToast, useToastWithUndo: () => jest.fn() }));

import { useBurnUp, useCycle, useCycles } from '@/components/pm/cycles/use-cycles';
import { useInbox } from '@/components/pm/inbox/use-inbox';
import type { ChangeNoticeStreamOptions } from '@/components/pm/live/change-notice-stream';
import { LiveUpdatesProvider, RESYNC_JITTER_MS, REVALIDATE_DEBOUNCE_MS, type OpenStream } from '@/components/pm/live/live-updates';
import { useMilestones } from '@/components/pm/milestones/use-milestones';
import { usePageComments } from '@/components/pm/pages/comments/use-page-comments';
import { useWorkItemRefs } from '@/components/pm/pages/editor/use-page-references';
import { usePage, usePageChildren } from '@/components/pm/pages/use-pages';
import { resetLiveWorkItemsForTests, ROW_BATCH_MS } from '@/components/pm/work-items/data/live-work-items';
import { useSavedViews } from '@/components/pm/work-items/data/use-saved-views';
import { CONFIG_REFRESH_MS, WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { useWorkItemList } from '@/components/pm/work-items/data/use-work-item-list';
import type { ChangeNotice } from '@/lib/pm/live/notice-schema';
import type { WorkItemAffordances, WorkItemRow, WorkItemViewConfig } from '@/lib/pm/work-items/types';

let stream: ChangeNoticeStreamOptions | null = null;
const load = async () => ((opts: ChangeNoticeStreamOptions) => ((stream = opts), { close: () => undefined, dropped: () => 0 })) as OpenStream;

const reads = () => mockGet.mock.calls.map(([url]) => String(url).replace('/api/t/acme', ''));

async function settle(ms = 0) {
    await act(async () => {
        await jest.advanceTimersByTimeAsync(ms);
    });
}

async function mount(children: React.ReactNode) {
    render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <LiveUpdatesProvider load={load} random={() => 0.5}>
                {children}
            </LiveUpdatesProvider>
        </SWRConfig>,
    );
    await settle(1);
    mockGet.mockClear();
}

/** What is read again after `notice`. */
async function readAgainOn(notice: ChangeNotice): Promise<string[]> {
    mockGet.mockClear();
    act(() => stream!.onNotice(notice));
    await settle(REVALIDATE_DEBOUNCE_MS + 1);
    return reads();
}

beforeEach(() => {
    jest.useFakeTimers();
    resetLiveWorkItemsForTests();
    mockRefresh.mockClear();
    mockGet.mockReset();
    mockGet.mockImplementation(async () => ({}));
    stream = null;
    (globalThis as unknown as { EventSource?: unknown }).EventSource = class {};
});

afterEach(() => {
    cleanup();
    resetLiveWorkItemsForTests();
    delete (globalThis as unknown as { EventSource?: unknown }).EventSource;
    jest.useRealTimers();
});

describe('cycles and milestones', () => {
    function Cycles() {
        useCycles();
        useCycle('c1');
        useBurnUp('c1');
        return null;
    }

    it('reads the list on any cycle, and one cycle with its burn-up only on its own', async () => {
        await mount(<Cycles />);
        expect((await readAgainOn({ kind: 'cycle', op: 'upsert', id: 'c1' })).sort()).toEqual(['/pm/cycles', '/pm/cycles/c1', '/pm/cycles/c1/burn-up']);
        expect(await readAgainOn({ kind: 'cycle', op: 'upsert', id: 'c2' })).toEqual(['/pm/cycles']);
    });

    it('does not count an item changed in a cycle again: its counts follow the cycle\'s own notices', async () => {
        await mount(<Cycles />);
        expect(await readAgainOn({ kind: 'workItem', op: 'upsert', id: 'w1', projectId: 'p1', version: 2 })).toEqual([]);
    });

    it('reads a project\'s milestones on that project\'s only', async () => {
        function Milestones() {
            useMilestones('p1');
            return null;
        }
        await mount(<Milestones />);
        expect(await readAgainOn({ kind: 'milestone', op: 'upsert', id: 'm1', projectId: 'p1' })).toEqual(['/pm/projects/p1/milestones']);
        expect(await readAgainOn({ kind: 'milestone', op: 'upsert', id: 'm2', projectId: 'p2' })).toEqual([]);
    });
});

describe('saved views', () => {
    it('reads the menu again when a view the reader may see changes', async () => {
        function Views() {
            useSavedViews('p1');
            return null;
        }
        await mount(<Views />);
        expect(await readAgainOn({ kind: 'savedView', op: 'delete', id: 'v1' })).toEqual(['/pm/views?projectId=p1']);
    });
});

describe('pages', () => {
    it('reads a tree on that tree\'s notices only', async () => {
        function Trees() {
            usePageChildren({ kind: 'workspace' }, null);
            usePageChildren({ kind: 'project', projectId: 'p1' }, null);
            return null;
        }
        await mount(<Trees />);
        expect(await readAgainOn({ kind: 'pageTree' })).toEqual(['/pm/pages?scope=workspace']);
        expect(await readAgainOn({ kind: 'pageTree', projectId: 'p1' })).toEqual(['/pm/pages?projectId=p1']);
        expect(await readAgainOn({ kind: 'pageTree', projectId: 'p2' })).toEqual([]);
    });

    it('reads a page when it is deleted, moved or its tree changes, and its comments when one is written', async () => {
        function Page() {
            usePage('pg1');
            usePageComments('pg1');
            return null;
        }
        mockGet.mockImplementation(async (url: string) => (url.endsWith('/pages/pg1') ? { scope: { kind: 'project', projectId: 'p1' } } : { comments: [] }));
        await mount(<Page />);
        expect(await readAgainOn({ kind: 'page', op: 'delete', pageId: 'pg1' })).toEqual(['/pm/pages/pg1']);
        expect(await readAgainOn({ kind: 'pageTree', projectId: 'p1' })).toEqual(['/pm/pages/pg1']);
        expect(await readAgainOn({ kind: 'page', op: 'comments', pageId: 'pg1' })).toEqual(['/pm/pages/pg1/comments']);
        expect(await readAgainOn({ kind: 'page', op: 'comments', pageId: 'pg2' })).toEqual([]);
        expect(await readAgainOn({ kind: 'pageTree' })).toEqual([]);
    });
});

describe('work items', () => {
    const row = (id: string, over: Partial<WorkItemRow> = {}) => ({ id, key: id, title: id, projectId: 'p1', stateId: 'todo', stateCategory: 'UNSTARTED', sortKey: id, version: 1, labelIds: [], ...over }) as unknown as WorkItemRow;

    it('places a new item in the list from one read of the row, without reading the list again', async () => {
        function List() {
            const { items } = useWorkItemList({ projectId: 'p1' });
            return <ol>{items.map((r) => <li key={r.id}>{r.title}</li>)}</ol>;
        }
        mockGet.mockImplementation(async (url: string) =>
            url.includes('/work-items/rows?')
                ? { rows: [{ ...row('b', { title: 'Someone else\'s' }), access: 'read' }] }
                : { items: [row('a'), row('c')], pageInfo: { hasNextPage: false } },
        );
        await mount(<List />);
        expect(await readAgainOn({ kind: 'workItem', op: 'upsert', id: 'b', projectId: 'p1', version: 1 })).toEqual(['/pm/work-items/rows?ids=b']);
        expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['a', 'Someone else\'s', 'c']);
    });

    it('takes a deleted item out at once, asking nothing', async () => {
        function List() {
            const { items } = useWorkItemList({ projectId: 'p1' });
            return <ol>{items.map((r) => <li key={r.id}>{r.title}</li>)}</ol>;
        }
        mockGet.mockImplementation(async () => ({ items: [row('a'), row('c')], pageInfo: { hasNextPage: false } }));
        await mount(<List />);
        expect(await readAgainOn({ kind: 'workItem', op: 'delete', id: 'a', projectId: 'p1', version: 2 })).toEqual([]);
        expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['c']);
    });

    it('reads a page\'s item chips again when one of them changes', async () => {
        const named = ['w1', 'w2'];
        function Chips() {
            const refs = useWorkItemRefs(named);
            return <span>{refs.size}</span>;
        }
        mockGet.mockImplementation(async () => ({ refs: named.map((id) => ({ id, access: 'read' })) }));
        await mount(<Chips />);
        await readAgainOn({ kind: 'workItem', op: 'upsert', id: 'w2', projectId: 'p9', version: 2 });
        await settle(ROW_BATCH_MS);
        expect(reads()).toEqual(['/pm/work-items/refs?ids=w1,w2']);
        expect(await readAgainOn({ kind: 'workItem', op: 'upsert', id: 'w3', projectId: 'p9', version: 2 })).toEqual([]);
    });
});

describe('the Inbox', () => {
    it('reads its page and the rail\'s count again once for a burst of the person\'s bells, and after a gap', async () => {
        function Inbox() {
            useInbox('unread', null);
            return null;
        }
        mockGet.mockImplementation(async () => ({ items: [], unreadCount: 0, pageInfo: { hasNextPage: false } }));
        await mount(<Inbox />);
        act(() => stream!.onNotice({ kind: 'notification', userId: 'u1' }));
        expect(await readAgainOn({ kind: 'notification', userId: 'u1' })).toEqual(['/pm/inbox?view=unread&limit=50']);
        mockGet.mockClear();
        act(() => stream!.onResync('reconnect'));
        await settle(RESYNC_JITTER_MS + 1);
        expect(reads()).toEqual(['/pm/inbox?view=unread&limit=50']);
    });
});

describe('the view configuration', () => {
    const CONFIG = { projects: [], teams: [], states: [], types: [], labels: [], customFields: [], cycles: [], milestones: [], fieldSetEntries: [] } as unknown as WorkItemViewConfig;
    const NOTHING = {} as WorkItemAffordances;

    it('refreshes the page once a second at most, only where the page is live', async () => {
        await mount(
            <WorkConfigProvider config={CONFIG} affordances={NOTHING} live>
                <span />
            </WorkConfigProvider>,
        );
        act(() => {
            stream!.onNotice({ kind: 'project', op: 'upsert', id: 'p1', version: 2 });
            stream!.onNotice({ kind: 'cycle', op: 'upsert', id: 'c1' });
        });
        await settle(CONFIG_REFRESH_MS + 1);
        expect(mockRefresh).toHaveBeenCalledTimes(1);

        cleanup();
        await mount(
            <WorkConfigProvider config={CONFIG} affordances={NOTHING}>
                <span />
            </WorkConfigProvider>,
        );
        act(() => stream!.onNotice({ kind: 'project', op: 'upsert', id: 'p1', version: 3 }));
        await settle(CONFIG_REFRESH_MS + 1);
        expect(mockRefresh).toHaveBeenCalledTimes(1);
    });
});
