/**
 * What a person puts back by hand while its removal can still be undone stays.
 *
 * The undo toast holds a removal back for five seconds and hides the row
 * meanwhile. Added again in that time, the row was still on the server: the add
 * changed nothing or changed that row, which stayed hidden and was then removed.
 * Each writer that can put the same thing back takes the waiting removal back
 * first (`takeBackRemoval`).
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { SWRConfig } from 'swr';

jest.mock('sonner', () => jest.requireActual('../helpers/undo-toasts').sonnerDouble);
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock());
jest.mock('next/navigation', () => ({ useParams: () => ({ tenantSlug: 'acme' }), useRouter: () => ({ refresh: jest.fn() }) }));
jest.mock('@/lib/tenant-context-provider', () => {
    const apiUrl = (path: string) => `/api/t/acme${path}`;
    return { ...jest.requireActual('@/lib/tenant-context-provider'), useTenantApiUrl: () => apiUrl };
});

import { useGoalWrites } from '@/components/pm/goals/use-goals';
import { useSourceWrites } from '@/components/pm/import/use-imports';
import { useRecipientListWrites } from '@/components/pm/recipient-lists/use-recipient-lists';
import { useUndoDelete } from '@/components/pm/settings/use-undo-delete';
import { useTimesheetWrites } from '@/components/pm/time/use-timesheets';
import { useTimelineWrites } from '@/components/pm/work-items/data/use-timeline-writes';
import { useWorkItemCollab } from '@/components/pm/work-items/data/use-work-item-collab';
import { useWorkItemMutations } from '@/components/pm/work-items/data/use-work-item-mutations';
import { useWorkItemSeries } from '@/components/pm/work-items/data/use-recurrence';
import { useWorkloadWrites } from '@/components/pm/workload/use-workload';
import { __pendingUndoToastCountForTest, __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';
import type { RecipientListData } from '@/lib/pm/recipient-lists/types';
import type { RelationRow, WorkItemRow } from '@/lib/pm/work-items/types';

import { closeUndoWindows, undoToasts } from '../helpers/undo-toasts';

const API = '/api/t/acme/pm';
let sent: Array<{ method: string; path: string; body: unknown }>;

function useWriters() {
    return {
        items: useWorkItemMutations(),
        collab: useWorkItemCollab('B'),
        timeline: useTimelineWrites(),
        series: useWorkItemSeries('B'),
        lists: useRecipientListWrites(null),
        rates: useTimesheetWrites(),
        workload: useWorkloadWrites(),
        goals: useGoalWrites(),
        sources: useSourceWrites(),
        undoDelete: useUndoDelete(),
    };
}
type Writers = ReturnType<typeof useWriters>;

const ITEM = { id: 'B', key: 'A-2', version: 3, answerCommentId: 'c1', labelIds: [], stateCategory: 'DONE' } as unknown as WorkItemRow;
const LIST = { id: 'l1', projectId: null, name: 'Legal', memberUserIds: ['bob', 'cy'] } as unknown as RecipientListData;
const relation = (type: RelationRow['type'], other: string): RelationRow => ({ id: 'r1', type, createdAt: '2026-01-01T00:00:00.000Z', item: { id: other, hidden: true } });
const WEEKLY = { frequency: 'WEEKLY', interval: 1, weekdays: [1], endsOn: null, maxOccurrences: null, leadDays: 0 } as const;

/** What is taken away, how it is put back, and the write that would take it away after that. */
const CASES: Array<[name: string, remove: (w: Writers) => void, putBack: (w: Writers) => unknown, removal: RegExp]> = [
    ['the answer of an item', (w) => w.items.clearAnswer(ITEM), (w) => w.items.markAnswer(ITEM, 'c1', null), /^DELETE \/work-items\/B\/answer$/],
    ['another answer of the item', (w) => w.items.clearAnswer(ITEM), (w) => w.items.markAnswer(ITEM, 'c2', null), /^DELETE \/work-items\/B\/answer$/],
    ['a watcher, with a recipient list', (w) => w.collab.removeWatcher('cy', false), (w) => w.collab.addRecipientList(LIST), /^DELETE .*\/watchers/],
    ['a relation', (w) => w.collab.removeRelation(relation('DUPLICATES', 'Z'), 'outgoing'), (w) => w.collab.addRelation('DUPLICATES', 'Z'), /^DELETE .*\/relations/],
    ['a relation that has no direction', (w) => w.collab.removeRelation(relation('RELATES', 'A'), 'incoming'), (w) => w.collab.addRelation('RELATES', 'A'), /^DELETE .*\/relations/],
    ['what blocks the item', (w) => w.collab.removeRelation(relation('BLOCKS', 'A'), 'incoming'), (w) => w.collab.addBlockedBy('A'), /^DELETE .*\/relations/],
    ['a dependency on the timeline', (w) => w.timeline.removeDependency({ id: 'r1', fromId: 'A', toId: 'B' }, 'A blocks B'), (w) => w.timeline.addDependency('A', 'B'), /^DELETE .*\/relations/],
    ['a dependency, on the page of the item', (w) => w.timeline.removeDependency({ id: 'r1', fromId: 'A', toId: 'B' }, 'A blocks B'), (w) => w.collab.addBlockedBy('A'), /^DELETE .*\/relations/],
    ['a linked page', (w) => w.collab.removeLink({ id: 'k1', location: 'page-1' }), (w) => w.collab.addPageLink('page-1'), /^DELETE .*\/links/],
    ['the repeat of an item', (w) => w.series.stop(), (w) => w.series.save({ ...WEEKLY, weekdays: [1] }), /^DELETE .*\/recurrence$/],
    ['a member of a recipient list', (w) => w.lists.removeMember(LIST, 'bob', 'Bob'), (w) => w.lists.addMember(LIST, 'bob'), /^PATCH .*\/members \{"remove"/],
    ['a rate', (w) => w.rates.removeRate({ level: 'WORKSPACE' }, { id: 'x', effectiveFrom: '2027-02-01' }), (w) => w.rates.setRate({ level: 'WORKSPACE' }, { effectiveFrom: '2027-02-01', hourlyRateMinor: 5000 }), /^DELETE \/billable-rates/],
    ['a change of capacity', (w) => w.workload.removeCapacity({ id: 'x', userId: 'bob', version: 1, effectiveFrom: '2027-02-01' }), (w) => w.workload.setCapacity('bob', { effectiveFrom: '2027-02-01', weeklyMinutes: 1200, calendarTeamId: null }, undefined), /^DELETE .*\/capacity/],
    ['the initiative of a project, by a move to another', (w) => w.goals.unlinkProject({ id: 'p1', name: 'Web' }, 'i1'), (w) => w.goals.linkProject('p1', 'i2'), /^PUT .*\/initiative \{"initiativeId":null\}/],
    [
        'a connected source',
        (w) => w.undoDelete({ path: '/pm/import-sources', without: (x) => x, deletePath: '/pm/import-sources/made', message: 'Removed' }),
        (w) => w.sources.connect({ kind: 'LINEAR', token: 'not-a-real-one' }),
        /^DELETE .*\/made$/,
    ],
];

let writers: { current: Writers };
beforeEach(() => {
    undoToasts.length = 0;
    sent = [];
    global.fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
        const method = init.method ?? 'GET';
        if (method !== 'GET') sent.push({ method, path: url.slice(API.length), body: init.body ? JSON.parse(String(init.body)) : undefined });
        const body = method === 'GET' ? null : { id: 'made', added: [], skipped: 0 };
        return { ok: true, status: 200, url, json: async () => body, text: async () => JSON.stringify(body), headers: new Headers() };
    }) as unknown as typeof fetch;
    writers = renderHook(useWriters, { wrapper: ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig> }).result;
});
afterEach(() => {
    act(() => __resetPendingUndoToastsForTest());
    cleanup();
});

const written = () => sent.map((s) => `${s.method} ${s.path}${s.body === undefined ? '' : ` ${JSON.stringify(s.body)}`}`);

describe('put back by hand while its removal waits', () => {
    it.each(CASES)('%s stays: the removal is not sent', async (_name, remove, putBack, removal) => {
        act(() => remove(writers.current));
        expect(__pendingUndoToastCountForTest()).toBe(1);
        await act(async () => void (await putBack(writers.current)));
        expect(__pendingUndoToastCountForTest()).toBe(0);
        await closeUndoWindows();
        expect(written().filter((w) => removal.test(w))).toEqual([]);
    });

    it.each(CASES)('%s, left alone, is removed when the window closes', async (_name, remove, _putBack, removal) => {
        act(() => remove(writers.current));
        await closeUndoWindows();
        expect(written()).toEqual([expect.stringMatching(removal)]);
    });

    it('a relation the server still has is not asked for twice', async () => {
        act(() => writers.current.collab.removeRelation(relation('BLOCKS', 'A'), 'incoming'));
        let ok: unknown;
        await act(async () => void (ok = await writers.current.collab.addBlockedBy('A')));
        expect(ok).toBe(true);
        expect(sent).toEqual([]);
    });

    it('another relation of the same two items leaves the removal as it is', async () => {
        act(() => writers.current.collab.removeRelation(relation('BLOCKS', 'A'), 'incoming'));
        await act(async () => void (await writers.current.collab.addRelation('RELATES', 'A')));
        await closeUndoWindows();
        expect(written()).toEqual(['POST /work-items/B/relations {"type":"RELATES","toId":"A"}', 'DELETE /work-items/B/relations/r1']);
    });
});
