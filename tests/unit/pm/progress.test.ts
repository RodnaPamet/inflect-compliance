/**
 * Progress, derived and never stored (Islestone module A7a): cancelled items
 * leave the scope, done and started are counted apart, zero items is no
 * progress (never complete), and "late" is a past date with open items. Since
 * A16 a goal counts every item reached through its project path or its own
 * goal exactly once, checked over the two grouped reads against a naive
 * per-item count (Islestone's property, drawn from fixed seeds here).
 */
import type { WorkflowStateCategory } from '@prisma/client';

import { NO_PROGRESS, goalProgress, isComplete, isLate, percentDone, progressByKey, progressOf, sumProgress, type DirectGoalCount, type Progress } from '@/app-layer/domain/pm/progress';

import { draw } from '../../helpers/pm-seeded-random';

const CATEGORIES: WorkflowStateCategory[] = ['BACKLOG', 'UNSTARTED', 'STARTED', 'DONE', 'CANCELLED'];

describe('the PM module progress', () => {
    it('counts scope without cancelled items, done and started apart', () => {
        expect(
            progressOf([
                { stateCategory: 'BACKLOG', count: 2 },
                { stateCategory: 'STARTED', count: 3 },
                { stateCategory: 'DONE', count: 4 },
                { stateCategory: 'CANCELLED', count: 9 },
            ]),
        ).toEqual({ scope: 9, done: 4, started: 3 });
        expect(progressOf([])).toEqual(NO_PROGRESS);
    });

    it('tallies per key and leaves rows with no key out', () => {
        const map = progressByKey([
            { key: 'a', stateCategory: 'DONE', count: 1 },
            { key: 'a', stateCategory: 'UNSTARTED', count: 1 },
            { key: null, stateCategory: 'DONE', count: 5 },
            { key: 'b', stateCategory: 'CANCELLED', count: 2 },
        ]);
        expect([...map.entries()]).toEqual([
            ['a', { scope: 2, done: 1, started: 0 }],
            ['b', { scope: 0, done: 0, started: 0 }],
        ]);
    });

    it('is late only with a past date and open items', () => {
        const today = new Date('2026-12-19T00:00:00Z');
        const yesterday = new Date('2026-12-18T00:00:00Z');
        expect(isLate(yesterday, { scope: 2, done: 1 }, today)).toBe(true);
        expect(isLate(yesterday, { scope: 2, done: 2 }, today)).toBe(false);
        expect(isLate(today, { scope: 2, done: 0 }, today)).toBe(false);
        expect(isLate(null, { scope: 2, done: 0 }, today)).toBe(false);
        expect(isLate(yesterday.getTime(), { scope: 1, done: 0 }, today.getTime())).toBe(true);
    });

    it('rounds the share done, and an empty scope is 0, never 100', () => {
        expect(percentDone({ scope: 3, done: 2 })).toBe(67);
        expect(percentDone({ scope: 0, done: 0 })).toBe(0);
        expect(percentDone({ scope: 4, done: 4 })).toBe(100);
    });

    it('is complete only with something in scope and all of it done', () => {
        expect(isComplete(progressOf([]))).toBe(false);
        expect(isComplete(progressOf([{ stateCategory: 'CANCELLED', count: 3 }]))).toBe(false);
        expect(isComplete(progressOf([{ stateCategory: 'DONE', count: 2 }, { stateCategory: 'CANCELLED', count: 1 }]))).toBe(true);
        expect(isComplete({ scope: 2, done: 1, started: 1 })).toBe(false);
    });

    it('adds progresses, an absent one as nothing', () => {
        expect(sumProgress([{ scope: 2, done: 1, started: 0 }, undefined, { scope: 2, done: 0, started: 2 }])).toEqual({ scope: 4, done: 1, started: 2 });
        expect(sumProgress([])).toEqual(NO_PROGRESS);
    });
});

describe("a PM goal's progress", () => {
    it('counts an item reached through its project and its own goal once', () => {
        const byProject = new Map<string, Progress>([['p1', { scope: 2, done: 1, started: 0 }]]);
        const direct: DirectGoalCount[] = [
            // Names the goal AND sits in the goal's project: already counted.
            { goalId: 'g1', projectId: 'p1', stateCategory: 'DONE', count: 1 },
            // Names a goal below it, in another project: counted once more.
            { goalId: 'g2', projectId: 'p9', stateCategory: 'STARTED', count: 1 },
            // Names a goal outside the subtree: not counted.
            { goalId: 'gx', projectId: 'p9', stateCategory: 'DONE', count: 4 },
        ];
        expect(goalProgress(new Set(['p1']), new Set(['g1', 'g2']), byProject, direct)).toEqual({ scope: 3, done: 1, started: 1 });
        expect(goalProgress(new Set(), new Set(['g1']), new Map(), [])).toEqual(NO_PROGRESS);
    });

    it('matches a naive per-item count over random workspaces', () => {
        for (let seed = 1; seed <= 200; seed++) {
            const d = draw(seed);
            const items = Array.from({ length: d.int(0, 60) }, () => ({ project: d.int(0, 5), goal: d.chance(0.5) ? d.int(0, 5) : null, category: d.pick(CATEGORIES) }));
            const projectIds = new Set(d.uniqueInts(0, 5, 0, 6).map((p) => `p${p}`));
            const goalIds = new Set(d.uniqueInts(0, 5, 0, 6).map((g) => `g${g}`));
            // The two grouped reads, as the repository returns them.
            const byProject = progressByKey(items.map((i) => ({ key: `p${i.project}`, stateCategory: i.category, count: 1 })));
            const direct: DirectGoalCount[] = items.flatMap((i) => (i.goal === null ? [] : [{ goalId: `g${i.goal}`, projectId: `p${i.project}`, stateCategory: i.category, count: 1 }]));
            // Naive: each item at most once, when it is reached either way.
            const reached = items.filter((i) => projectIds.has(`p${i.project}`) || (i.goal !== null && goalIds.has(`g${i.goal}`)));
            expect({ seed, p: goalProgress(projectIds, goalIds, byProject, direct) }).toEqual({ seed, p: progressOf(reached.map((i) => ({ stateCategory: i.category, count: 1 }))) });
        }
    });
});
