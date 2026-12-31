/**
 * The arrival row in the pure measures (Islestone module A39a; Islestone's
 * `tests/unit/domain/analytics-arrival.test.ts`, sub-phase 5.5a, same licensor;
 * its owner decision 730): an import's insert row is the item's arrival, never
 * a creation, a completion or an entry into Started. An item that arrived has
 * no lead time, and no cycle time or age until it enters Started here.
 */
import type { WorkflowStateCategory } from '@prisma/client';

import { completionAsOf, completionSpans, type SpanRow } from '@/app-layer/domain/pm/analytics/completion';
import { ageStartAsOf, completionInstantsAsOf } from '@/app-layer/domain/pm/analytics/durations';
import { flowSweep } from '@/app-layer/domain/pm/analytics/flow';
import { isCompletionRow, type RecordFact } from '@/app-layer/domain/pm/analytics/record';
import { toEpochDay } from '@/app-layer/domain/pm/schedule/calendar';

let seq = 0;
function f(at: string, stateCategory: WorkflowStateCategory, extra: Partial<RecordFact> = {}): RecordFact {
    seq += 1;
    return { workItemId: 'w', projectId: 'p1', teamId: 't1', cycleId: null, stateCategory, deleted: false, at: new Date(at), seq, ...extra };
}
const R = (iso: string) => new Date(iso).getTime();

describe('an import arrival in the pure measures', () => {
    it('is never a completion row', () => {
        expect(isCompletionRow({ stateCategory: 'DONE', arrival: true }, null)).toBe(false);
        expect(isCompletionRow({ stateCategory: 'DONE' }, null)).toBe(true);
    });

    it('an item that arrived done is not completed', () => {
        expect(completionAsOf([f('2026-11-02T09:00:00Z', 'DONE', { arrival: true })], R('2026-11-10T00:00:00Z'))).toBeNull();
    });

    it('an item reopened and done again here completes at that change, with no lead time', () => {
        const rows = [f('2026-11-02T09:00:00Z', 'DONE', { arrival: true }), f('2026-11-03T09:00:00Z', 'STARTED'), f('2026-11-05T09:00:00Z', 'DONE')];
        const c = completionInstantsAsOf(rows, R('2026-11-10T00:00:00Z'))!;
        expect(c.completedAt.toISOString()).toBe('2026-11-05T09:00:00.000Z');
        expect(c.startedAt?.toISOString()).toBe('2026-11-03T09:00:00.000Z');
        expect(c.createdAt).toBeNull();
    });

    it('an item that arrived started has no start until it enters Started here', () => {
        const arrived = [f('2026-11-02T09:00:00Z', 'STARTED', { arrival: true })];
        expect(ageStartAsOf(arrived, R('2026-11-10T00:00:00Z'))).toBeNull();
        const done = completionInstantsAsOf([...arrived, f('2026-11-04T09:00:00Z', 'DONE')], R('2026-11-10T00:00:00Z'))!;
        expect(done.startedAt).toBeNull();
        const again = [...arrived, f('2026-11-03T09:00:00Z', 'UNSTARTED'), f('2026-11-04T09:00:00Z', 'STARTED')];
        expect(ageStartAsOf(again, R('2026-11-10T00:00:00Z'))?.startedAt.toISOString()).toBe('2026-11-04T09:00:00.000Z');
    });

    it('a forecast span never starts at an arrival', () => {
        const rows: SpanRow[] = [
            { at: new Date('2026-11-02T09:00:00Z'), seq: 1, stateCategory: 'DONE', fromStateCategory: null, deleted: false, inScope: true, arrival: true },
            { at: new Date('2026-11-03T09:00:00Z'), seq: 2, stateCategory: 'STARTED', fromStateCategory: 'DONE', deleted: false, inScope: false },
            { at: new Date('2026-11-04T09:00:00Z'), seq: 3, stateCategory: 'DONE', fromStateCategory: 'STARTED', deleted: false, inScope: true },
        ];
        expect(completionSpans(rows)).toEqual([{ completedAt: new Date('2026-11-04T09:00:00Z'), from: new Date('2026-11-04T09:00:00Z'), to: null }]);
        expect(completionSpans(rows.slice(0, 1))).toEqual([]);
    });

    it('cumulative flow places an arrived done item among those done before the window', () => {
        const flow = flowSweep({
            fromDay: toEpochDay('2026-11-04'),
            toDay: toEpochDay('2026-11-05'),
            now: new Date('2026-11-06T00:00:00Z'),
            timeZone: 'UTC',
            facts: [f('2026-11-05T09:00:00Z', 'DONE', { arrival: true })],
            inScope: () => true,
            doneSince: new Date('2026-11-04T00:00:00Z'),
            measure: 'items',
        });
        const last = flow[flow.length - 1]!;
        expect(last.counts.DONE_BEFORE).toBe(1);
        expect(last.counts.DONE).toBe(0);
    });
});
