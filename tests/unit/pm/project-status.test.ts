/**
 * The pure rules of a project's status (Islestone module 7.4a): what came into
 * its work and left it, what slipped, and the signals over figures measured
 * elsewhere. That the reads hand these rules what the record holds, and that
 * the figures are the Analytics page's, is `tests/integration/pm-project-status.test.ts`.
 */
import { compileCalendar, DEFAULT_WORKING_WEEKDAYS, defaultCalendar, toEpochDay, type EpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import { computeSchedule } from '@/app-layer/domain/pm/schedule/engine';
import type { ScheduleEdge, ScheduleItem } from '@/app-layer/domain/pm/schedule/types';
import { countByHow, scopeChangesOf, type Place, type PlaceChange } from '@/app-layer/domain/pm/status/changes';
import { criticalBlockers, longStarted, longStartedLimit, LONG_STARTED_MIN_MEASURED, scopeGrew, weeksOver } from '@/app-layer/domain/pm/status/signals';
import { dueDateOutcome, type DueDateMove } from '@/app-layer/domain/pm/status/slips';
import { STATUS_ADDED_HOW, STATUS_LEFT_HOW } from '@/lib/pm/status/types';

const at = (n: number) => new Date(Date.UTC(2031, 2, n, 9));

type Path = readonly [Place | 'CREATED' | 'IMPORTED', ...Place[]];

/** An item's steps, one a day from the 1st: where it was before, or what its own first row was, then each place it came to. */
function steps(workItemId: string, [start, ...places]: Path): PlaceChange[] {
    const first = start === 'CREATED' || start === 'IMPORTED' ? start : null;
    return places.map((to, i) => ({ workItemId, at: at(i + 1), from: i > 0 ? places[i - 1]! : first ? null : (start as Place), to, first: i === 0 ? first : null }));
}

/** One item's outcome in words: `added how@day`, `left how@day`. */
function outcome(path: Path) {
    const { added, left } = scopeChangesOf(steps('x', path));
    const say = (r?: { how: string; at: Date }) => (r ? `${r.how}@${r.at.getUTCDate()}` : null);
    return [say(added[0]), say(left[0])];
}

describe('what came into the work and what left it', () => {
    it.each([
        ['made here', ['CREATED', 'IN'], 'CREATED@1', null],
        ['brought by an import', ['IMPORTED', 'IN'], 'IMPORTED@1', null],
        ['moved in', ['ELSEWHERE', 'IN'], 'MOVED_IN@1', null],
        ['reopened after a cancellation', ['CANCELLED', 'IN'], 'BACK@1', null],
        ['restored', ['DELETED', 'IN'], 'BACK@1', null],
        ['moved out', ['IN', 'ELSEWHERE'], null, 'MOVED@1'],
        ['cancelled', ['IN', 'CANCELLED'], null, 'CANCELLED@1'],
        ['deleted', ['IN', 'DELETED'], null, 'DELETED@1'],
        ['moved out and back in', ['IN', 'ELSEWHERE', 'IN'], null, null],
        ['cancelled and reopened', ['IN', 'CANCELLED', 'IN'], null, null],
        ['deleted and restored', ['IN', 'DELETED', 'IN'], null, null],
        ['moved in and out again', ['ELSEWHERE', 'IN', 'ELSEWHERE'], null, null],
        ['cancelled, then deleted: gone by the end, since the day it was cancelled', ['IN', 'CANCELLED', 'DELETED'], null, 'DELETED@1'],
        ['out, back and out: the last time counts', ['IN', 'ELSEWHERE', 'IN', 'ELSEWHERE'], null, 'MOVED@3'],
        ['in, out and in: the last time counts', ['ELSEWHERE', 'IN', 'ELSEWHERE', 'IN'], 'MOVED_IN@3', null],
        ['moved in, then taken up again: the last step says how', ['ELSEWHERE', 'IN', 'CANCELLED', 'IN'], 'BACK@3', null],
        // "Created" on the Analytics page counts an item by where it was made, so it is added here, and has left.
        ['made here and moved out', ['CREATED', 'IN', 'ELSEWHERE'], 'CREATED@1', 'MOVED@2'],
        ['made here and cancelled', ['CREATED', 'IN', 'CANCELLED'], 'CREATED@1', 'CANCELLED@2'],
        ['made here already cancelled', ['CREATED', 'CANCELLED'], 'CREATED@1', 'CANCELLED@1'],
        ['made here, out and back: once, when it was made', ['CREATED', 'IN', 'ELSEWHERE', 'IN'], 'CREATED@1', null],
        ['made and deleted within the period', ['CREATED', 'IN', 'DELETED'], null, null],
        ['made elsewhere and moved in', ['CREATED', 'ELSEWHERE', 'IN'], 'MOVED_IN@2', null],
        ['imported and cancelled within the period', ['IMPORTED', 'IN', 'CANCELLED'], null, null],
        ['never in it', ['ELSEWHERE', 'CANCELLED', 'ELSEWHERE'], null, null],
    ] as Array<[string, Path, string | null, string | null]>)('%s', (_name, path, added, left) => {
        expect(outcome(path)).toEqual([added, left]);
    });

    it('is the scope at the end, whatever an item did: before + added - left', () => {
        const places: Place[] = ['IN', 'CANCELLED', 'ELSEWHERE', 'DELETED'];
        const paths: Path[] = [];
        const walk = (path: Path, depth: number) => {
            if (path.length > 1) paths.push(path);
            if (depth > 0) for (const p of places) if (p !== path.at(-1)) walk([...path, p], depth - 1);
        };
        for (const start of [...places, 'CREATED', 'IMPORTED'] as const) walk([start], 4);
        expect(paths.length).toBeGreaterThan(700);
        for (const path of paths) {
            const { added, left } = scopeChangesOf(steps('x', path));
            const before = path[0] === 'IN' ? 1 : 0;
            const after = path.at(-1) === 'IN' ? 1 : 0;
            expect([path, before + added.length - left.length]).toEqual([path, after]);
        }
    });

    it('lists the newest first and counts each kind', () => {
        const { added, left } = scopeChangesOf([
            ...steps('a', ['CREATED', 'IN']),
            ...steps('b', ['ELSEWHERE', 'IN', 'ELSEWHERE', 'IN']),
            ...steps('c', ['CREATED', 'IN', 'CANCELLED']),
            ...steps('d', ['IN', 'DELETED']),
        ]);
        expect(added.map((a) => a.workItemId)).toEqual(['b', 'a', 'c']);
        expect(countByHow(STATUS_ADDED_HOW, added)).toEqual({ CREATED: 2, IMPORTED: 0, MOVED_IN: 1, BACK: 0 });
        expect(left.map((l) => l.workItemId)).toEqual(['c', 'd']);
        expect(countByHow(STATUS_LEFT_HOW, left)).toEqual({ MOVED: 0, CANCELLED: 1, DELETED: 1 });
    });

    it('an empty project has neither', () => {
        expect(scopeChangesOf([])).toEqual({ added: [], left: [] });
        expect(countByHow(STATUS_LEFT_HOW, [])).toEqual({ MOVED: 0, CANCELLED: 0, DELETED: 0 });
    });
});

describe('what slipped', () => {
    const day = (d: string | null): EpochDay | null => (d === null ? null : toEpochDay(`2031-03-${d}`));
    /** An item's changes in the period: each date it moved from, and the one it ended with. */
    const moves = (workItemId: string, before: Array<string | null>, after: string | null): DueDateMove[] => before.map((from) => ({ workItemId, from: day(from), after: day(after) }));
    const said = (list: readonly DueDateMove[], calendar = defaultCalendar()) => {
        const o = dueDateOutcome(list, calendar);
        return { slipped: o.slipped.map((s) => [s.workItemId, s.from, s.to, s.workingDays]), undated: o.undated.map((u) => [u.workItemId, u.from]), earlier: o.earlier };
    };
    const NOTHING = { slipped: [], undated: [], earlier: 0 };

    it('counts an item once, from its first date to its last', () => {
        // Monday the 10th, then the 12th, the 11th, and at last Monday the 17th.
        expect(said(moves('a', ['10', '12', '11'], '17'))).toEqual({ ...NOTHING, slipped: [['a', day('10'), day('17'), 5]] });
    });

    it.each([
        ['a due date set for the first time', [null], '20', NOTHING],
        ['set for the first time and moved earlier', [null, '20'], '18', { ...NOTHING, earlier: 1 }],
        ['moved later and back again', ['10', '17'], '10', NOTHING],
        ['moved earlier', ['17'], '10', { ...NOTHING, earlier: 1 }],
        ['taken away', ['10'], null, { ...NOTHING, undated: [['a', day('10')]] }],
        ['taken away after a move', ['10', '14'], null, { ...NOTHING, undated: [['a', day('10')]] }],
        ['taken away and put back where it was', ['10', null], '10', NOTHING],
        ['taken away and put back later: the gap hides no slip', ['10', null], '12', { ...NOTHING, slipped: [['a', day('10'), day('12'), 2]] }],
        ['set for the first time and then moved later', [null, '10'], '12', { ...NOTHING, slipped: [['a', day('10'), day('12'), 2]] }],
        ['a row that says nothing of the dates (from before they were kept)', [null], null, NOTHING],
    ] as Array<[string, Array<string | null>, string | null, ReturnType<typeof said>]>)('%s', (_name, before, after, expected) => {
        expect(said(moves('a', before, after))).toEqual(expected);
    });

    it('measures working days on the calendar given', () => {
        // Friday the 14th to Monday the 17th, and Saturday the 15th to Sunday the 16th.
        expect(said([...moves('a', ['14'], '17'), ...moves('b', ['15'], '16')]).slipped.map((s) => s[3])).toEqual([1, 0]);
        const closed = compileCalendar({ id: 'closed', workingWeekdays: DEFAULT_WORKING_WEEKDAYS, holidays: [toEpochDay('2031-03-17')] });
        expect(said(moves('a', ['14'], '18'), closed).slipped[0]![3]).toBe(1);
    });

    it('names the furthest slip first', () => {
        expect(said([...moves('a', ['10'], '11'), ...moves('b', ['10'], '20'), ...moves('c', ['03'], '04')]).slipped.map((s) => s[0])).toEqual(['b', 'a', 'c']);
    });

    it('an empty project has none', () => expect(said([])).toEqual(NOTHING));
});

describe('started for too long', () => {
    const aged = (...ages: number[]) => ages.map((age, i) => ({ id: `i${i}`, age }));

    it('needs enough finished items to know the team by', () => {
        expect(longStartedLimit({ count: LONG_STARTED_MIN_MEASURED - 1, p85: 4 })).toBeNull();
        expect(longStartedLimit({ count: LONG_STARTED_MIN_MEASURED, p85: 4 })).toBe(4);
        expect(longStartedLimit({ count: 0, p85: null })).toBeNull();
        expect(longStarted(aged(400), null)).toEqual([]);
    });

    it('an item at the limit is not over it; the oldest first', () => {
        expect(longStarted(aged(4, 5, 9, 1), 4).map((a) => a.age)).toEqual([9, 5]);
    });
});

describe('blockers on the critical path', () => {
    const day = (d: number) => toEpochDay('2031-03-03') + d;
    const item = (id: string, from: number | null, to: number | null): ScheduleItem => ({
        id,
        calendarId: 'w',
        parentId: null,
        plannedStart: from === null ? null : day(from),
        plannedFinish: to === null ? null : day(to),
        status: 'open',
        actualStart: null,
        actualFinish: null,
        milestoneDue: null,
        projectDue: null,
    });
    // Monday to Wednesday, then two days, and one day with room before the two are over.
    const DATED = [item('a', 0, 2), item('b', 3, 4), item('c', 3, 3)];
    const EDGES: ScheduleEdge[] = [
        { from: 'a', to: 'b' },
        { from: 'a', to: 'c' },
    ];
    const blockersOf = (items: ScheduleItem[], edges: ScheduleEdge[], open = items.map((i) => i.id)) => {
        const s = computeSchedule({ asOf: day(0), calendars: [{ id: 'w', workingWeekdays: DEFAULT_WORKING_WEEKDAYS, holidays: [] }], items, edges });
        if (!s.ok) throw new Error(s.error);
        return criticalBlockers(s, new Set(open));
    };

    it('names what the path waits for, and holds against it only the items on the path', () => {
        expect(blockersOf(DATED, EDGES)).toEqual([{ id: 'a', lateDays: 0, holdsUp: ['b'] }]);
    });

    it('nothing is held up when nothing blocks, or when the only blocker has room to spare', () => {
        expect(blockersOf(DATED, [])).toEqual([]);
        expect(blockersOf([...DATED, item('d', 0, 0)], [{ from: 'd', to: 'c' }])).toEqual([]);
    });

    it('is not known when none of the open items has a date, as the timeline then asks for dates', () => {
        expect(blockersOf([item('a', null, null), item('b', null, null)], [{ from: 'a', to: 'b' }])).toBeNull();
        // Another project's item stands on the timeline with dates; the project's own have none.
        expect(blockersOf([...DATED, item('own', null, null)], EDGES, ['own'])).toBeNull();
    });
});

describe('scope growth and capacity', () => {
    it('is raised only when more came in than was finished', () => {
        expect([scopeGrew(3, 2), scopeGrew(2, 2), scopeGrew(0, 0), scopeGrew(1, 5)]).toEqual([true, false, false, false]);
    });

    it('names the weeks a person is over, and only those', () => {
        expect(weeksOver(['2031-03-17', '2031-03-24', '2031-03-31'], [0, 90, 0])).toEqual([{ week: '2031-03-24', overMinutes: 90 }]);
    });
});
