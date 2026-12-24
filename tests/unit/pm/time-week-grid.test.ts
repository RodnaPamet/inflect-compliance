/**
 * My time's week grid as data, and what a delete takes out of the cached
 * reads (Islestone module A19d; Islestone's `week-grid-model.test.ts`, same
 * licensor).
 */
import { clockText, dayHeading, todayKey } from '@/components/pm/time/time-format';
import { isTimeKey, withoutEntry } from '@/components/pm/time/use-time';
import { buildWeekGrid, type WeekEntry } from '@/components/pm/time/week-grid-model';
import type { TimeEntryItem, TimeWeekData, WorkItemTimeData } from '@/lib/pm/time/entries';
import { weekDays } from '@/lib/pm/time/week';

const item = (key: string): TimeEntryItem => ({ kind: 'visible', id: `id-${key}`, key, title: key, projectId: 'p', closed: false, billableByDefault: false });
let n = 0;
const entry = (of: TimeEntryItem, workDate: string, minutes: number | null): WeekEntry => ({
    id: `e${(n += 1)}`, userId: 'u', workItemId: of.kind === 'visible' ? of.id : null, projectId: 'p', workDate, minutes,
    source: minutes === null ? 'TIMER' : 'MANUAL', billable: false, description: null, version: 1, createdAt: '', updatedAt: '', item: of,
});

describe('the week grid', () => {
    it('sums an item\'s entries per day, orders rows by key with the shared rows last, and counts a running timer nowhere', () => {
        const grid = buildWeekGrid({
            weekStart: '2026-11-23',
            entries: [
                entry({ kind: 'deleted' }, '2026-11-23', 5),
                entry(item('TME-10'), '2026-11-24', 30),
                entry(item('TME-2'), '2026-11-24', 60),
                entry(item('TME-2'), '2026-11-24', 15),
                entry({ kind: 'hidden' }, '2026-11-25', 10),
                entry({ kind: 'deleted' }, '2026-11-29', 7),
                entry(item('TME-10'), '2026-11-27', null),
            ],
        });
        expect(grid.rows.map((r) => (r.item.kind === 'visible' ? r.item.key : r.key))).toEqual(['TME-2', 'TME-10', 'hidden', 'deleted']);
        expect(grid.rows[0]!.cells[1]).toMatchObject({ date: '2026-11-24', minutes: 75, timerOn: false });
        expect(grid.rows[0]!.cells[1]!.entries).toHaveLength(2);
        expect(grid.rows[1]!.cells[4]).toMatchObject({ minutes: 0, entries: [], timerOn: true });
        expect(grid.rows[3]!.total).toBe(12);
        expect(grid.dayTotals).toEqual([5, 105, 10, 0, 0, 0, 7]);
        expect(grid.total).toBe(127);
    });
});

describe('a delete held behind the undo toast', () => {
    it('leaves the cached week and the cached item time with their totals, and no other read', () => {
        const kept = entry(item('TME-1'), '2026-11-24', 40);
        const gone = entry(item('TME-1'), '2026-11-24', 20);
        const week: TimeWeekData = {
            userId: 'u', weekStart: '2026-11-23', entries: [kept, gone], totalMinutes: 60, viewer: { edit: true },
            dayTotals: weekDays('2026-11-23').map((date) => ({ date, minutes: date === '2026-11-24' ? 60 : 0 })),
        };
        const after = withoutEntry(week, gone.id) as TimeWeekData;
        expect(after.entries).toEqual([kept]);
        expect(after.totalMinutes).toBe(40);
        expect(after.dayTotals[1]).toEqual({ date: '2026-11-24', minutes: 40 });
        const time: WorkItemTimeData = {
            workItemId: 'id-TME-1', totalMinutes: 100, ownMinutes: 60, pageInfo: { hasNextPage: false }, viewer: { track: true, viewAll: true }, billableByDefault: false,
            entries: [{ ...kept, personName: 'Ana' }, { ...gone, personName: 'Ana' }],
        };
        expect(withoutEntry(time, gone.id)).toMatchObject({ totalMinutes: 80, ownMinutes: 40, entries: [{ id: kept.id }] });
        expect(withoutEntry({ ...time, totalMinutes: null }, gone.id)).toMatchObject({ totalMinutes: null, ownMinutes: 40 });
        for (const untouched of [undefined, null, { timer: null }]) expect(withoutEntry(untouched, gone.id)).toBe(untouched);
        expect(withoutEntry(week, 'another')).toBe(week);
    });

    it('knows the time reads among the other cache keys', () => {
        for (const key of ['/api/t/acme/pm/time-entries?week=2026-11-23', '/api/t/acme/pm/time-entries/timer', '/api/t/acme/pm/work-items/w1/time', '/api/t/acme/pm/work-items/w1/time?cursor=x']) expect(isTimeKey(key)).toBe(true);
        for (const key of ['/api/t/acme/pm/work-items/w1', '/api/t/acme/pm/work-items/w1/timeline', null]) expect(isTimeKey(key)).toBe(false);
    });
});

describe('how time reads', () => {
    it('words a timer, a day and today', () => {
        expect(clockText(0.9)).toBe('0:00');
        expect(clockText(42.6)).toBe('0:42');
        expect(clockText(720)).toBe('12:00');
        expect(clockText(-3)).toBe('0:00');
        expect(dayHeading('2026-11-24')).toBe('Tue 24');
        expect(todayKey(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
    });
});
