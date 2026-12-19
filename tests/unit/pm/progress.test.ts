/**
 * Progress, derived and never stored (Islestone module A7a): cancelled items
 * leave the scope, done and started are counted apart, zero items is no
 * progress (never complete), and "late" is a past date with open items.
 */
import { NO_PROGRESS, isLate, percentDone, progressByKey, progressOf } from '@/app-layer/domain/pm/progress';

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
});
