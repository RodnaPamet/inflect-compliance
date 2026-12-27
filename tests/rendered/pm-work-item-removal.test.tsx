/**
 * A work item taken away behind the undo toast stays away in every view that
 * shows it, for as long as the toast says so (#6731).
 *
 * The delete used to take the row out of each view's cached copy. The next read
 * of a list, a focus or a neighbour's change, brought it back while the toast
 * still said that it was gone, and Undo put back the row as it had been.
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { SWRConfig } from 'swr';

const toasts: Array<{ onUndo: (id: string) => void; pendingId: string }> = [];
jest.mock('sonner', () => ({
    toast: Object.assign(jest.fn(), {
        custom: (factory: (id: number) => React.ReactElement<{ onUndo: (id: string) => void; pendingId: string }>) => toasts.push(factory(toasts.length + 1).props),
        dismiss: jest.fn(),
        error: jest.fn(),
    }),
}));
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock());
jest.mock('next/navigation', () => ({ useParams: () => ({ tenantSlug: 'acme' }), useRouter: () => ({ refresh: jest.fn() }) }));
jest.mock('@/lib/tenant-context-provider', () => {
    const apiUrl = (path: string) => `/api/t/acme${path}`;
    return { ...jest.requireActual('@/lib/tenant-context-provider'), useTenantApiUrl: () => apiUrl };
});

import { useTimelineWrites } from '@/components/pm/work-items/data/use-timeline-writes';
import { useWorkItemCalendar } from '@/components/pm/work-items/data/use-work-item-calendar';
import { useWorkItem, useWorkItemCollab } from '@/components/pm/work-items/data/use-work-item-collab';
import { useWorkItemList } from '@/components/pm/work-items/data/use-work-item-list';
import { useWorkItemMutations } from '@/components/pm/work-items/data/use-work-item-mutations';
import { useWorkItemTimeline } from '@/components/pm/work-items/data/use-work-item-timeline';
import { liveSurfaces } from '@/components/pm/work-items/data/work-item-cache';
import { __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';
import type { TimelineData } from '@/lib/pm/work-items/timeline';
import { encodeTimeline } from '@/lib/pm/work-items/timeline-wire';
import type { WorkItemRow } from '@/lib/pm/work-items/types';

const API = '/api/t/acme/pm/work-items';
/** What the server holds. */
let items: Array<{ id: string; key: string; dueDate: string | null; answerCommentId: string | null; labelIds: string[] }>;
let sent: Array<{ method: string; url: string; keepalive: boolean }>;
let refuse: boolean;
/** Held back until it resolves: the answer to a PATCH. */
let slow: Promise<void> | null;

const item = (id: string) => ({ id, key: id, dueDate: '2026-03-03', answerCommentId: null, labelIds: ['l1', 'l2'] });
const row = (id: string) => items.find((i) => i.id === id) as unknown as WorkItemRow;

function timeline(): TimelineData {
    return {
        asOf: '2026-03-02',
        rows: items.map((i, n) => ({
            id: i.id, key: i.key, title: i.id, projectId: 'p1', teamId: 't1', typeId: 'ty', stateCategory: 'UNSTARTED', assigneeId: null, parentId: null, sortKey: `a${n}`,
            startDate: '2026-03-02', dueDate: i.dueDate, actualStart: null, actualFinish: null, milestoneId: null, calendarId: 'c', version: 1, context: false,
        })),
        edges: items.length > 1 ? [{ id: 'edge', fromId: items[0]!.id, toId: items[1]!.id }] : [],
        calendars: [{ id: 'c', teamId: null, timeZone: 'UTC', workingWeekdays: [1, 2, 3, 4, 5], holidays: [] }],
        milestones: [], projects: [], hiddenDependencies: 0, omittedContextRows: 0,
    };
}

function answer(url: string): unknown {
    const path = url.slice(API.length);
    if (path.startsWith('/timeline')) return encodeTimeline(timeline());
    if (path.startsWith('/calendar')) return { items: items.map((i) => ({ ...i, version: 1 })) };
    const one = items.find((i) => path === `/${i.id}`);
    if (one) return { ...one, answer: one.answerCommentId ? { commentId: one.answerCommentId } : null, labels: one.labelIds.map((id) => ({ id })) };
    // Two items a page.
    const from = Number(/cursor=(\d+)/.exec(path)?.[1] ?? 0);
    return { items: items.slice(from, from + 2).map((i) => ({ ...i })), pageInfo: { hasNextPage: from + 2 < items.length, nextCursor: String(from + 2) } };
}

const PROJECT = { projectId: 'p1' };
const MARCH = { from: '2026-03-01', to: '2026-03-31' };
function useViews() {
    return {
        list: useWorkItemList(PROJECT),
        timeline: useWorkItemTimeline(PROJECT).data,
        calendar: useWorkItemCalendar(PROJECT, MARCH).data,
        detail: useWorkItem('A-2').data,
        mutations: useWorkItemMutations(),
        collab: useWorkItemCollab('A-2'),
        dates: useTimelineWrites(),
    };
}
let page: { current: ReturnType<typeof useViews> };

const pass = (ms: number) => act(async () => jest.advanceTimersByTimeAsync(ms));
const undo = () => act(async () => toasts.at(-1)!.onUndo(toasts.at(-1)!.pendingId));
const readAgain = async () => {
    await act(async () => {
        const all = liveSurfaces();
        for (const view of [...all.lists, ...all.timelines, ...all.calendars]) view.revalidate();
    });
    await pass(0);
};
const shown = () => ({
    list: page.current.list.items.map((i) => i.id).join(' '),
    timeline: page.current.timeline!.rows.map((i) => i.id).join(' '),
    calendar: page.current.calendar!.items.map((i) => i.id).join(' '),
});
const everywhere = (ids: string) => ({ list: ids, timeline: ids, calendar: ids });
const writes = () => sent.filter((s) => s.method !== 'GET');

beforeEach(async () => {
    jest.useFakeTimers();
    toasts.length = 0;
    items = ['A-1', 'A-2', 'A-3'].map(item);
    sent = [];
    refuse = false;
    slow = null;
    global.fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
        const method = init.method ?? 'GET';
        sent.push({ method, url, keepalive: init.keepalive === true });
        const refused = method !== 'GET' && refuse;
        const gone = method === 'DELETE' ? /work-items\/([^/]+)$/.exec(url)?.[1] : null;
        if (!refused && gone) items = items.filter((i) => i.id !== gone);
        if (!refused && url.endsWith('/bulk/delete')) items = items.filter((i) => !(JSON.parse(String(init.body)) as { workItemIds: string[] }).workItemIds.includes(i.id));
        const label = /labels(?:\/([^/]+))?$/.exec(url);
        if (label && method === 'DELETE') items = items.map((i) => ({ ...i, labelIds: i.labelIds.filter((l) => l !== label[1]) }));
        if (method === 'PATCH') await slow;
        const body = method === 'GET' ? answer(url) : method === 'PATCH' ? { ...(answer(url) as object), ...JSON.parse(String(init.body)), version: 2 } : {};
        return { ok: !refused, status: refused ? 409 : 200, json: async () => body, text: async () => JSON.stringify(body), headers: new Headers() };
    }) as unknown as typeof fetch;
    page = renderHook(useViews, { wrapper: ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig> }).result;
    await pass(0);
    await act(async () => page.current.list.loadMore());
    await pass(0);
    expect(shown()).toEqual(everywhere('A-1 A-2 A-3'));
});
afterEach(() => {
    act(() => __resetPendingUndoToastsForTest());
    cleanup();
    jest.useRealTimers();
});

describe('a deleted work item', () => {
    it('leaves every view at once, and stays away when they are read again', async () => {
        await act(async () => page.current.mutations.remove(row('A-3')));
        expect(shown()).toEqual(everywhere('A-1 A-2'));
        items.push(item('A-4'));
        await readAgain();
        expect(shown()).toEqual(everywhere('A-1 A-2 A-4'));
        expect(writes()).toEqual([]);
    });

    it('comes back with Undo as the server has it now', async () => {
        await act(async () => page.current.mutations.remove(row('A-2')));
        items = items.map((i) => (i.id === 'A-2' ? { ...i, dueDate: '2026-03-20' } : i));
        await readAgain();
        await undo();
        expect(shown()).toEqual(everywhere('A-1 A-2 A-3'));
        expect(page.current.list.items[1]!.dueDate).toBe('2026-03-20');
        await pass(6_000);
        expect(writes()).toEqual([]);
    });

    it('is gone for good when the window closes, and in no view in between', async () => {
        await act(async () => page.current.mutations.remove(row('A-2')));
        const seen: unknown[] = [];
        for (let ms = 0; ms < 5_100; ms += 100) {
            await pass(100);
            seen.push(shown());
        }
        expect(new Set(seen.map((s) => JSON.stringify(s)))).toEqual(new Set([JSON.stringify(everywhere('A-1 A-3'))]));
        expect(writes()).toEqual([{ method: 'DELETE', url: `${API}/A-2`, keepalive: false }]);
    });

    it('comes back when the server refuses', async () => {
        refuse = true;
        await act(async () => page.current.mutations.remove(row('A-2')));
        await pass(5_100);
        expect(shown()).toEqual(everywhere('A-1 A-2 A-3'));
    });

    it('is deleted when the page is left first, one or several', async () => {
        await act(async () => page.current.mutations.bulkRemove([row('A-1'), row('A-3')]));
        expect(shown()).toEqual(everywhere('A-2'));
        window.dispatchEvent(new Event('pagehide'));
        expect(writes()).toEqual([{ method: 'POST', url: `${API}/bulk/delete`, keepalive: true }]);
        await pass(0);
        expect(shown()).toEqual(everywhere('A-2'));
    });
});

describe('what is taken off an item, or moved on the timeline', () => {
    it('stays off its detail while that is read again', async () => {
        await act(async () => page.current.collab.removeLabel('l1'));
        expect(page.current.detail!.labelIds).toEqual(['l2']);
        await act(async () => page.current.mutations.updateFields(row('A-2'), {}));
        await pass(0);
        expect(page.current.detail!.labelIds).toEqual(['l2']);
        await undo();
        expect(page.current.detail!.labelIds).toEqual(['l1', 'l2']);
    });

    it('an answer cleared does not take the one marked after it', async () => {
        items = items.map((i) => (i.id === 'A-2' ? { ...i, answerCommentId: 'c-1' } : i));
        await act(async () => page.current.mutations.markAnswer(row('A-2'), 'c-1', null));
        await pass(0);
        await act(async () => page.current.mutations.clearAnswer(row('A-2')));
        expect(page.current.detail!.answer).toBeNull();
        items = items.map((i) => (i.id === 'A-2' ? { ...i, answerCommentId: 'c-2' } : i));
        await act(async () => page.current.mutations.markAnswer(row('A-2'), 'c-2', null));
        sent = [];
        await pass(5_100);
        expect(writes()).toEqual([]);
        expect(page.current.detail!.answerCommentId).toBe('c-2');
    });

    it('put back by hand while it waits, it shows at once and is not taken off after all', async () => {
        await act(async () => page.current.collab.removeLabel('l1'));
        await act(async () => void page.current.collab.addLabels(['l1']));
        await pass(100);
        expect(page.current.detail!.labelIds).toEqual(['l1', 'l2']);
        await pass(6_000);
        expect(writes().map((w) => w.method)).toEqual(['POST']);
        expect(page.current.detail!.labelIds).toEqual(['l1', 'l2']);
    });

    it('an answer is cleared also while another field of the item is being saved', async () => {
        items = items.map((i) => (i.id === 'A-2' ? { ...i, answerCommentId: 'c-1' } : i));
        await act(async () => page.current.mutations.updateFields(row('A-2'), {}));
        await pass(0);
        await act(async () => page.current.mutations.clearAnswer(page.current.detail as never));
        await pass(4_500);
        slow = new Promise(() => {});
        await act(async () => void page.current.mutations.updateFields(page.current.detail as never, { title: 'New' }));
        await pass(1_000);
        expect(writes().filter((w) => w.method === 'DELETE')).toHaveLength(1);
    });

    it('new dates that wait do not cover newer ones', async () => {
        const [at, next] = page.current.timeline!.rows;
        const pushed = { id: next!.id, version: 1, from: { startDate: '2026-03-02', dueDate: '2026-03-03' }, to: { startDate: '2026-03-11', dueDate: '2026-03-12' } };
        await act(async () => page.current.dates.reschedule({ row: at!, to: { startDate: '2026-03-09', dueDate: '2026-03-10' }, pushed: [pushed as never] }));
        expect(page.current.timeline!.rows[1]!.dueDate).toBe('2026-03-12');
        await act(async () => void page.current.dates.changeDates(page.current.timeline!.rows[1]!, { startDate: '2026-03-16', dueDate: '2026-03-17' }));
        await pass(0);
        expect(page.current.timeline!.rows.map((r) => r.dueDate)).toEqual(['2026-03-10', '2026-03-17', '2026-03-03']);
    });

    it('new dates and a dependency taken off hold on the timeline and the calendar while they are read again', async () => {
        const at = page.current.timeline!.rows[0]!;
        await act(async () => {
            page.current.dates.reschedule({ row: at, to: { startDate: '2026-03-09', dueDate: '2026-03-10' }, pushed: [] });
            page.current.dates.removeDependency(page.current.timeline!.edges[0]!, 'A-1 blocks A-2');
        });
        await readAgain();
        expect(page.current.timeline!.rows[0]!.dueDate).toBe('2026-03-10');
        expect(page.current.calendar!.items[0]!.dueDate).toBe('2026-03-10');
        expect(page.current.timeline!.edges).toEqual([]);
        await undo();
        expect(page.current.timeline!.edges).toHaveLength(1);
        expect(page.current.timeline!.rows[0]!.dueDate).toBe('2026-03-10');
    });
});
