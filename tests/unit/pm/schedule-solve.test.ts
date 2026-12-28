/**
 * The PM module's schedule: new dates out of what somebody asks for (roadmap
 * 7.5b, `src/app-layer/domain/pm/schedule/solve.ts`). Named cases first, each a
 * small project a person could have drawn, then seeded random graphs, where the
 * engine is what the answer is held to: with the new dates written, it places
 * every moved item on exactly these days.
 */
import { compileCalendar, fromEpochDay, nextWorkingDay, previousWorkingDay, toEpochDay, workingDaysInclusive, type CalendarSpec, type IsoWeekday } from '@/app-layer/domain/pm/schedule/calendar';
import { computeSchedule } from '@/app-layer/domain/pm/schedule/engine';
import { solveSchedule, type ScheduleConstraint, type SolveResult } from '@/app-layer/domain/pm/schedule/solve';
import type { ItemSchedule, ScheduleEdge, ScheduleInput, ScheduleItem } from '@/app-layer/domain/pm/schedule/types';
import { itemTree, leafNeighbours } from '@/app-layer/domain/pm/schedule/tree';
import { holds, type Draw } from '../../helpers/pm-seeded-random';

/** Monday, 4 January 2027. */
const TODAY = toEpochDay('2027-01-04');
const day = (value: string) => toEpochDay(`2027-01-${value}`);
const WEEK: CalendarSpec = { id: 'week', workingWeekdays: [1, 2, 3, 4, 5], holidays: [] };

const item = (id: string, start: string | null, due: string | null, over: Partial<ScheduleItem> = {}): ScheduleItem => ({
    id,
    calendarId: 'week',
    parentId: null,
    plannedStart: start === null ? null : day(start),
    plannedFinish: due === null ? null : day(due),
    status: 'open',
    actualStart: null,
    actualFinish: null,
    milestoneDue: null,
    projectDue: null,
    ...over,
});
const edges = (...pairs: string[]): ScheduleEdge[] => pairs.map((p) => ({ from: p.split('>')[0]!, to: p.split('>')[1]! }));
const fixed = (id: string): ScheduleConstraint => ({ id, kind: 'FIXED', date: null });
const notBefore = (id: string, on: string): ScheduleConstraint => ({ id, kind: 'NOT_BEFORE', date: day(on) });
const finishBy = (id: string, on: string): ScheduleConstraint => ({ id, kind: 'FINISH_BY', date: day(on) });

type Solved = Extract<SolveResult, { ok: true }>;
function solved(r: SolveResult): Solved {
    if (!r.ok) throw new Error(JSON.stringify(r));
    return r;
}
const solve = (items: ScheduleItem[], relations: ScheduleEdge[], constraints: ScheduleConstraint[], movable = items.map((i) => i.id), calendars = [WEEK]) =>
    solved(solveSchedule({ schedule: { asOf: TODAY, calendars, items, edges: relations }, constraints, movable: new Set(movable) }));
/** `a 11..12` and why: the days of January. */
const words = (r: Solved) =>
    r.moves.map(({ id, to, cause }) => {
        const on = (d: number | null) => (d === null ? '-' : fromEpochDay(d).slice(8));
        return `${id} ${on(to.startDate)}..${on(to.dueDate)} ${cause.kind === 'AFTER' ? `after ${cause.id}` : `${cause.kind} ${cause.constraint}`}`;
    });
const missed = (r: Solved) => r.unmet.map((u) => ({ ...u, day: fromEpochDay(u.day).slice(8) }));

describe('what moves later', () => {
    // a: two days from Monday the 11th; b waits for it, with a day between; c waits for b.
    const chain = [item('a', '11', '12'), item('b', '14', '15'), item('c', '18', '19')];
    const waits = edges('a>b', 'b>c');

    it('moves the item itself, then what waits for it, over a weekend, each with its cause', () => {
        expect(words(solve(chain, waits, [notBefore('a', '14')]))).toEqual(['a 14..15 CONSTRAINT 0', 'b 18..19 after a', 'c 20..21 after b']);
    });

    it('uses the room between two items up first', () => {
        expect(words(solve(chain, waits, [notBefore('a', '12')]))).toEqual(['a 12..13 CONSTRAINT 0']);
    });

    it('moves nothing for a day the plan keeps anyway, and starts on the next working day after a weekend', () => {
        expect(solve(chain, waits, [notBefore('a', '11')])).toEqual({ ok: true, moves: [], unmet: [], stays: [], outgrown: [] });
        expect(words(solve([item('a', '11', '12')], [], [notBefore('a', '16')]))).toEqual(['a 18..19 CONSTRAINT 0']);
    });

    it('leaves an item that was late before and has nothing to do with the change', () => {
        const old = { ...item('old', null, null), plannedStart: TODAY - 14, plannedFinish: TODAY - 10 };
        expect(words(solve([...chain, old], waits, [notBefore('a', '12')]))).toEqual(['a 12..13 CONSTRAINT 0']);
    });

    it('keeps an item that has one date at one date', () => {
        const r = solve([item('a', '11', '12'), item('due', null, '13'), item('start', '14', null)], edges('a>due', 'due>start'), [notBefore('a', '13')]);
        expect(words(r)).toEqual(['a 13..14 CONSTRAINT 0', 'due -..15 after a', 'start 18..- after due']);
    });

    it('holds each sub-item of a parent, and says when the parent’s own dates no longer hold them', () => {
        const items = [item('p', '11', '15'), item('s', '11', '12', { parentId: 'p' }), item('t', '13', '15', { parentId: 'p' }), item('z', '18', '18')];
        const r = solve(items, edges('p>z'), [notBefore('p', '14')]);
        expect(words(r)).toEqual(['s 14..15 CONSTRAINT 0', 't 14..18 CONSTRAINT 0', 'z 19..19 after t']);
        expect(r.outgrown).toEqual(['p']);
    });
});

describe('what moves earlier', () => {
    const chain = [item('a', '11', '12'), item('b', '14', '15'), item('c', '20', '21')];
    const waits = edges('a>b', 'b>c');

    it('pulls the item, and what it waits for, no further than the day asks', () => {
        // c by the 14th: it takes the 13th and 14th, b the 11th and 12th, a the 7th and 8th.
        expect(words(solve(chain, waits, [finishBy('c', '14')]))).toEqual(['a 07..08 FOR 0', 'b 11..12 FOR 0', 'c 13..14 CONSTRAINT 0']);
        // By the 19th only c has to give way: b ends on the 15th.
        expect(words(solve(chain, waits, [finishBy('c', '19')]))).toEqual(['c 18..19 CONSTRAINT 0']);
    });

    it('lets a fixed item hold by pulling what it waits for', () => {
        const items = [item('a', '11', '13'), item('b', '13', '14'), item('c', '15', '15')];
        const r = solve(items, edges('a>b', 'b>c'), [fixed('b')]);
        expect(words(r)).toEqual(['a 08..12 FOR 0']);
        expect(r.unmet).toEqual([]);
    });

    it('plans an item anew whose dates have passed, from today on', () => {
        const lapsed = { ...item('a', null, null), plannedStart: TODAY - 14, plannedFinish: TODAY - 13 };
        expect(words(solve([lapsed], [], [finishBy('a', '08')]))).toEqual(['a 04..05 CONSTRAINT 0']);
    });
});

describe('what cannot be met', () => {
    it('says the day it has instead, and that there are too few days from today on', () => {
        const items = [item('a', '11', '15'), item('b', '18', '20')];
        const r = solve(items, edges('a>b'), [finishBy('b', '08')]);
        expect(missed(r)).toEqual([{ constraint: 0, id: 'b', day: '13', hold: { kind: 'TODAY', id: 'a' } }]);
        // As near as it gets: from today on, without a gap.
        expect(words(r)).toEqual(['a 04..08 FOR 0', 'b 11..13 CONSTRAINT 0']);
    });

    it('names the other constraint: a day before which something must not start, or an item that stays', () => {
        const items = [item('a', '11', '12'), item('b', '13', '14')];
        const r = solve(items, edges('a>b'), [notBefore('a', '14'), finishBy('b', '15')]);
        expect(missed(r)).toEqual([{ constraint: 1, id: 'b', day: '19', hold: { kind: 'CONSTRAINT', constraint: 0 } }]);
        expect(words(r)).toEqual(['a 14..15 CONSTRAINT 0', 'b 18..19 after a']);

        const stays = solve(items, edges('a>b'), [fixed('a'), finishBy('b', '12')]);
        expect(missed(stays)).toEqual([{ constraint: 1, id: 'b', day: '14', hold: { kind: 'CONSTRAINT', constraint: 0 } }]);
        expect(stays.moves).toEqual([]);
    });

    it('names an item that has started, and one whose dates are not the caller’s to move', () => {
        const started = item('a', '04', '15', { status: 'started', actualStart: TODAY });
        const r = solve([started, item('b', '18', '19')], edges('a>b'), [finishBy('b', '15')]);
        expect(missed(r)).toEqual([{ constraint: 0, id: 'b', day: '19', hold: { kind: 'STARTED', id: 'a' } }]);

        const other = solve([item('a', '11', '15'), item('b', '18', '19')], edges('a>b'), [finishBy('b', '15')], ['b']);
        expect(missed(other)).toEqual([{ constraint: 0, id: 'b', day: '19', hold: { kind: 'STAYS', id: 'a' } }]);
        expect(other.moves).toEqual([]);
    });

    it('does not pull what would not help', () => {
        // b is held by the started a until the 15th, so x, which it also waits for, has time until then.
        const started = item('a', '04', '15', { status: 'started', actualStart: TODAY });
        const items = [started, item('x', '14', '18'), item('b', '19', '20')];
        const r = solve(items, edges('a>b', 'x>b'), [finishBy('b', '12')]);
        expect(words(r)).toEqual(['b 18..19 CONSTRAINT 0', 'x 13..15 FOR 0']);
        expect(missed(r)).toEqual([{ constraint: 0, id: 'b', day: '19', hold: { kind: 'STARTED', id: 'a' } }]);
    });

    it('says when a fixed item cannot hold', () => {
        const items = [item('a', '04', '08'), item('b', '06', '07')];
        const r = solve(items, edges('a>b'), [fixed('b')]);
        expect(missed(r)).toEqual([{ constraint: 0, id: 'b', day: '11', hold: { kind: 'TODAY', id: 'a' } }]);
        expect(r.moves).toEqual([]);
    });
});

describe('what stays', () => {
    it('names what the change reaches and cannot move: started, not the caller’s, without dates', () => {
        const items = [
            item('a', '11', '12'),
            item('going', '04', '13', { status: 'started', actualStart: TODAY }),
            item('other', '13', '14'),
            item('undated', null, null),
            item('after', '20', '21'),
        ];
        const r = solve(items, edges('a>going', 'a>other', 'a>undated', 'undated>after'), [notBefore('a', '18')], ['a', 'undated', 'after', 'going']);
        expect(words(r)).toEqual(['a 18..19 CONSTRAINT 0']);
        expect(r.stays).toEqual(['going', 'other', 'undated']);
    });

    it('names an item without dates that a day to end by rests on', () => {
        expect(solve([item('u', null, null), item('b', '13', '14')], edges('u>b'), [finishBy('b', '12')]).stays).toEqual(['u']);
        expect(solve([item('u', null, null), item('b', '13', '14')], edges('u>b'), [notBefore('b', '14')]).stays).toEqual([]);
    });
});

describe('what the engine refuses', () => {
    it('hands a loop on', () => {
        const input = { asOf: TODAY, calendars: [WEEK], items: [item('a', '11', '12'), item('b', '13', '14')], edges: edges('a>b', 'b>a') };
        expect(solveSchedule({ schedule: input, constraints: [], movable: new Set() })).toEqual({ ok: false, error: 'CYCLE', cycle: ['a', 'b'] });
    });
});

// ── Random graphs ──────────────────────────────────────────────────────

const RANGE = 60;
const drawDay = (d: Draw, p = 0.2): number | null => (d.chance(p) ? null : d.int(TODAY - 15, TODAY + RANGE));

interface Case {
    schedule: ScheduleInput;
    constraints: ScheduleConstraint[];
    movable: Set<string>;
}

function drawCase(d: Draw): Case {
    const calendars = Array.from(
        { length: d.int(1, 3) },
        (_, i): CalendarSpec => ({ id: `c${i}`, workingWeekdays: d.uniqueInts(1, 7, 2, 7) as IsoWeekday[], holidays: d.uniqueInts(TODAY - 20, TODAY + 120, 0, 10) }),
    );
    const n = d.int(2, 24);
    const id = (i: number) => `i${String(i).padStart(2, '0')}`;
    const items = Array.from({ length: n }, (_, i): ScheduleItem => {
        const status = d.pick(['open', 'open', 'open', 'open', 'started', 'done'] as const);
        const actualStart = d.int(TODAY - 20, TODAY);
        const plannedStart = drawDay(d);
        // Mostly the right way round; now and then not.
        const length = d.chance(0.06) ? -d.int(1, 5) : d.int(0, 9);
        return {
            id: id(i),
            calendarId: `c${d.int(0, calendars.length - 1)}`,
            parentId: i === 0 || d.chance(0.7) ? null : id(d.int(0, i - 1)),
            plannedStart,
            plannedFinish: d.chance(0.2) ? null : (plannedStart ?? d.int(TODAY - 15, TODAY + RANGE)) + length,
            status,
            actualStart: status === 'open' ? null : actualStart,
            actualFinish: status === 'done' ? Math.min(TODAY, actualStart + d.int(0, 10)) : null,
            milestoneDue: drawDay(d),
            projectDue: drawDay(d),
        };
    });
    const rank = d.shuffle(items.map((_, i) => i));
    const drawn = Array.from({ length: d.int(0, n * 2) }, () => [d.int(0, n - 1), d.int(0, n - 1)] as const);
    const relations = new Map(
        drawn.filter(([a, b]) => a !== b).map(([a, b]) => (rank[a]! < rank[b]! ? { from: id(a), to: id(b) } : { from: id(b), to: id(a) })).map((e) => [`${e.from}>${e.to}`, e]),
    );
    const constraints = Array.from({ length: d.int(1, 5) }, (): ScheduleConstraint => {
        const kind = d.pick(['FIXED', 'NOT_BEFORE', 'FINISH_BY'] as const);
        return { id: id(d.int(0, n - 1)), kind, date: kind === 'FIXED' ? null : d.int(TODAY, TODAY + RANGE) };
    });
    return { schedule: { asOf: TODAY, calendars, items, edges: [...relations.values()] }, constraints, movable: new Set(items.filter(() => d.chance(0.9)).map((i) => i.id)) };
}

/** A due date alone read as the day it is due on, as the solver reads it. */
function read(input: ScheduleInput): { items: Map<string, ScheduleItem>; at: Map<string, ItemSchedule> } | null {
    const parents = itemTree(input.items).children;
    const calendars = new Map(input.calendars.map((c) => [c.id, compileCalendar(c)]));
    const items = input.items.map((i) =>
        i.status === 'open' && !parents.has(i.id) && i.plannedStart === null && i.plannedFinish !== null ? { ...i, plannedStart: previousWorkingDay(calendars.get(i.calendarId)!, i.plannedFinish) } : i,
    );
    const result = computeSchedule({ ...input, items });
    return result.ok ? { items: new Map(items.map((i) => [i.id, i])), at: new Map(result.items.map((i) => [i.id, i])) } : null;
}
const written = (input: ScheduleInput, moves: Solved['moves']): ScheduleInput => {
    const to = new Map(moves.map((m) => [m.id, m.to]));
    return { ...input, items: input.items.map((i) => (to.has(i.id) ? { ...i, plannedStart: to.get(i.id)!.startDate, plannedFinish: to.get(i.id)!.dueDate } : i)) };
};
/** One random case and its answer, or 'skip' when a parent's relations make a loop of it. */
const property =
    (hold: (c: Case, answer: Solved, d: Draw) => boolean | void | 'skip') =>
    (d: Draw): boolean | void | 'skip' => {
        const c = drawCase(d);
        const answer = solveSchedule(c);
        return answer.ok ? hold(c, answer, d) : 'skip';
    };

describe('the solver over random plans', () => {
    it('gives only days the engine computes: with them written, it places each moved item on exactly these', () => {
        let moved = 0;
        holds(600, property((c, answer) => {
            const after = read(written(c.schedule, answer.moves))!;
            for (const { id, to } of answer.moves) {
                const at = after.at.get(id)!;
                if (to.startDate !== null) expect(to.startDate).toBe(at.earliestStart);
                if (to.dueDate !== null) expect(to.dueDate).toBe(at.earliestFinish);
                moved += 1;
            }
        }));
        expect(moved).toBeGreaterThan(300);
    });

    it('moves only what it may, keeps every length and the dates that are set, and never moves into the past', () => {
        holds(600, property((c, answer) => {
            const tree = itemTree(c.schedule.items);
            const items = new Map(c.schedule.items.map((i) => [i.id, i]));
            const held = new Set(c.constraints.filter((x) => x.kind === 'FIXED').flatMap((x) => tree.leavesOf(x.id)));
            for (const { id, to } of answer.moves) {
                const was = items.get(id)!;
                expect([was.status, tree.children.has(id), c.movable.has(id), held.has(id)]).toEqual(['open', false, true, false]);
                expect([to.startDate === null, to.dueDate === null]).toEqual([was.plannedStart === null, was.plannedFinish === null]);
                expect((to.startDate ?? to.dueDate)!).toBeGreaterThanOrEqual(TODAY);
                if (to.startDate === null || to.dueDate === null) continue;
                const cal = compileCalendar(c.schedule.calendars.find((x) => x.id === was.calendarId)!);
                expect(workingDaysInclusive(cal, to.startDate, to.dueDate)).toBe(Math.max(1, workingDaysInclusive(cal, was.plannedStart!, was.plannedFinish!)));
            }
        }));
    });

    it('meets a constraint, or says that it does not and with which day', () => {
        let said = 0;
        holds(600, property((c, answer) => {
            const tree = itemTree(c.schedule.items);
            const after = read(written(c.schedule, answer.moves))!;
            const before = read(c.schedule)!;
            c.constraints.forEach(({ id, kind, date }, i) => {
                const worst = tree.leavesOf(id).flatMap((leaf) => {
                    const was = before.items.get(leaf)!;
                    const at = after.at.get(leaf)!;
                    const cal = compileCalendar(c.schedule.calendars.find((x) => x.id === was.calendarId)!);
                    const dated = was.status === 'open' && (was.plannedStart !== null || was.plannedFinish !== null);
                    if (kind === 'FINISH_BY') return (dated || was.status === 'started') && at.earliestFinish > date! ? [at.earliestFinish] : [];
                    if (!dated) return [];
                    if (kind === 'NOT_BEFORE') return at.earliestStart < date! ? [at.earliestStart] : [];
                    const reversed = was.plannedStart! > (was.plannedFinish ?? was.plannedStart!);
                    const planned = reversed ? previousWorkingDay(cal, was.plannedFinish!) : nextWorkingDay(cal, was.plannedStart!);
                    return at.earliestStart > planned ? [at.earliestStart] : [];
                });
                const answered = answer.unmet.find((u) => u.constraint === i);
                expect(answered?.day).toBe(worst.length === 0 ? undefined : kind === 'NOT_BEFORE' ? Math.min(...worst) : Math.max(...worst));
                said += answered ? 1 : 0;
            });
        }));
        expect(said).toBeGreaterThan(100);
    });

    it('brings no item that it could move before one it waits for', () => {
        holds(600, property((c, answer) => {
            const before = read(c.schedule)!;
            const after = read(written(c.schedule, answer.moves))!;
            const held = new Set(c.constraints.filter((x) => x.kind === 'FIXED').flatMap((x) => itemTree(c.schedule.items).leavesOf(x.id)));
            const early = (of: typeof before, id: string) => of.at.get(id)!.conflicts.includes('STARTS_BEFORE_BLOCKER_FINISHES');
            for (const { id, plannedStart, plannedFinish } of c.schedule.items) {
                if (held.has(id) || !c.movable.has(id) || (plannedStart !== null && plannedFinish !== null && plannedStart > plannedFinish)) continue;
                if (before.items.get(id)!.status === 'open' && early(after, id)) expect(early(before, id)).toBe(true);
            }
        }));
    });

    it('pulls nothing that would not help: with one pulled item back where it was, a day that is met is missed, or it stands before what it waits for', () => {
        let pulled = 0;
        holds(600, property((c, answer) => {
            const was = new Map(c.schedule.items.map((i) => [i.id, i]));
            const tree = itemTree(c.schedule.items);
            const near = leafNeighbours(tree, c.schedule.edges);
            const met = read(written(c.schedule, answer.moves))!.at;
            const due = c.constraints.filter((x) => x.kind !== 'NOT_BEFORE').flatMap((x) => tree.leavesOf(x.id));
            for (const move of answer.moves) {
                const old = was.get(move.id)!;
                const isEarlier = (old.plannedStart ?? old.plannedFinish!) > (move.to.startDate ?? move.to.dueDate!) && move.cause.kind !== 'AFTER';
                if (!isEarlier) continue;
                pulled += 1;
                const without = read(written(c.schedule, answer.moves.filter((m) => m !== move)))!.at;
                expect([...due, ...near.after(move.id).keys()].some((id) => without.get(id)!.earliestFinish > met.get(id)!.earliestFinish)).toBe(true);
            }
        }));
        expect(pulled).toBeGreaterThan(100);
    });

    it('gives each move a cause that is one: what was asked of it, an item it waits for that ends the day before, or a day somebody asked a later item to end by', () => {
        const seen = new Set<string>();
        holds(600, property((c, answer) => {
            const tree = itemTree(c.schedule.items);
            const near = leafNeighbours(tree, c.schedule.edges);
            const after = read(written(c.schedule, answer.moves))!.at;
            for (const { id, cause, to } of answer.moves) {
                seen.add(cause.kind);
                if (cause.kind === 'AFTER') {
                    expect(near.before(id).has(cause.id)).toBe(true);
                    const cal = compileCalendar(c.schedule.calendars.find((x) => x.id === c.schedule.items.find((i) => i.id === id)!.calendarId)!);
                    const blocker = after.get(cause.id)!;
                    const free = blocker.durationDays > 0 ? blocker.earliestFinish + 1 : blocker.earliestStart;
                    if (to.startDate !== null) expect(to.startDate).toBe(nextWorkingDay(cal, free));
                    continue;
                }
                const asked = c.constraints[cause.constraint]!;
                const own = tree.leavesOf(asked.id).includes(id);
                expect(cause.kind === 'CONSTRAINT' ? own && asked.kind !== 'FIXED' : asked.kind !== 'NOT_BEFORE').toBe(true);
            }
        }));
        expect([...seen].sort()).toEqual(['AFTER', 'CONSTRAINT', 'FOR']);
    });

    it('answers the same whatever order the items and relations come in', () => {
        holds(200, property((c, answer, d) => {
            const shuffled = { ...c.schedule, items: d.shuffle(c.schedule.items), edges: d.shuffle(c.schedule.edges), calendars: d.shuffle(c.schedule.calendars) };
            expect(solveSchedule({ ...c, schedule: shuffled })).toEqual(answer);
        }));
    });

    it('has nothing left to move once its own answer is written', () => {
        holds(300, property((c, answer) => {
            const again = solved(solveSchedule({ ...c, schedule: written(c.schedule, answer.moves) }));
            expect(again.moves).toEqual([]);
        }));
    });
});
