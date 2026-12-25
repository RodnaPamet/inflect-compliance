/**
 * The PM module's schedule: why an item or a milestone is late (roadmap 7.5a,
 * `src/app-layer/domain/pm/schedule/why.ts`). Named cases first, each a small
 * project a person could have drawn, then seeded random graphs, where the
 * engine itself is what the walk is held to: the chain ends on the day the
 * engine computed, every step starts where its reason says, and taking the
 * first cause away moves the end.
 */
import { compileCalendar, isWorkingDay, nextWorkingDay, toEpochDay, workingDayDiff, type CalendarSpec, type IsoWeekday } from '@/app-layer/domain/pm/schedule/calendar';
import { computeSchedule } from '@/app-layer/domain/pm/schedule/engine';
import type { ScheduleEdge, ScheduleInput, ScheduleItem, ScheduleResult } from '@/app-layer/domain/pm/schedule/types';
import { readSchedule, whatIfDates, whatIfFields, type WhyStep } from '@/app-layer/domain/pm/schedule/why';
import { holds, type Draw } from '../../helpers/pm-seeded-random';

/** Friday, 2 January 2026: a weekend is ahead. */
const TODAY = toEpochDay('2026-01-02');
const day = (value: string) => toEpochDay(`2026-01-${value}`);

const WEEK: CalendarSpec = { id: 'week', workingWeekdays: [1, 2, 3, 4, 5], holidays: [] };

const item = (id: string, over: Partial<ScheduleItem> = {}): ScheduleItem => ({
    id,
    calendarId: 'week',
    parentId: null,
    plannedStart: null,
    plannedFinish: null,
    status: 'open',
    actualStart: null,
    actualFinish: null,
    milestoneDue: null,
    projectDue: null,
    ...over,
});

const edges = (...pairs: string[]): ScheduleEdge[] => pairs.map((p) => ({ from: p.split('>')[0]!, to: p.split('>')[1]! }));

function ok(r: ScheduleResult): Extract<ScheduleResult, { ok: true }> {
    if (!r.ok) throw new Error(JSON.stringify(r));
    return r;
}

function read(items: ScheduleItem[], relations: ScheduleEdge[] = [], calendars: CalendarSpec[] = [WEEK], asOf = TODAY) {
    const input: ScheduleInput = { asOf, calendars, items, edges: relations };
    const result = ok(computeSchedule(input));
    const placed = new Map(result.items.map((i) => [i.id, i]));
    return { input, placed, ...readSchedule(input, result) };
}

const path = (steps: readonly WhyStep[]) => steps.map((s) => `${s.id}:${s.reason}`);

describe('why an item is late: the walk', () => {
    it('follows the blocker that holds it, over a weekend, to the item that has not started', () => {
        // a: five days from Monday the 5th; b: planned the 7th to the 8th, waits for a.
        const w = read(
            [
                item('a', { plannedStart: day('05'), plannedFinish: day('09') }),
                item('b', { plannedStart: day('07'), plannedFinish: day('08') }),
            ],
            edges('a>b'),
        );
        const why = w.whyItem('b');
        expect(why).toMatchObject({ state: 'WILL_BE_LATE', finish: day('13'), missed: [{ deadline: 'DUE_DATE', date: day('08'), days: 3, passed: false }] });
        expect(path(why.steps)).toEqual(['a:START_DATE', 'b:BLOCKED']);
        // a ends on Friday: b waits over the 10th and the 11th.
        expect(why.steps[1]).toMatchObject({ blocker: 'a', relation: { from: 'a', to: 'b' }, start: day('12'), gap: { from: day('10'), to: day('11'), weekend: 2, holidays: [] } });
        // Without its start date a could begin today, a Friday.
        expect(why.steps[0]).toMatchObject({ freeFrom: TODAY, start: day('05'), gap: null });
    });

    it('names a holiday in the gap apart from the weekend, and one inside an item', () => {
        const calendars = [{ ...WEEK, holidays: [day('12'), day('14')] }];
        const w = read(
            [item('a', { plannedStart: day('05'), plannedFinish: day('09') }), item('b', { plannedStart: day('06'), plannedFinish: day('07') })],
            edges('a>b'),
            calendars,
        );
        const b = w.whyItem('b').steps[1]!;
        expect(b.gap).toEqual({ from: day('10'), to: day('12'), weekend: 2, holidays: [day('12')] });
        expect(b).toMatchObject({ start: day('13'), finish: day('15'), inside: { weekend: 0, holidays: [day('14')] } });
    });

    it('two blockers that hold it equally: one is followed, the other is named as holding it too', () => {
        const same = { plannedStart: day('05'), plannedFinish: day('09') };
        const w = read([item('a', same), item('b', same), item('c', { plannedFinish: day('06') })], edges('a>c', 'b>c'));
        const [first, last] = w.whyItem('c').steps;
        expect(first!.id).toBe('a');
        expect(last).toMatchObject({ reason: 'BLOCKED', blocker: 'a', tied: ['b'], startDateToo: false });
    });

    it('a blocker that ends on a Friday and one that ends the Saturday after hold it equally; the later is followed', () => {
        const six: CalendarSpec = { id: 'six', workingWeekdays: [1, 2, 3, 4, 5, 6], holidays: [] };
        const w = read(
            [
                item('a', { plannedStart: day('05'), plannedFinish: day('09') }),
                item('b', { plannedStart: day('05'), plannedFinish: day('10'), calendarId: 'six' }),
                item('c', { plannedFinish: day('06') }),
            ],
            edges('a>c', 'b>c'),
            [WEEK, six],
        );
        expect(w.whyItem('c').steps.at(-1)).toMatchObject({ blocker: 'b', tied: ['a'], start: day('12') });
    });

    it('a start date a person set later than the blocker ends is the cause, with the day it could start without it', () => {
        const w = read(
            [item('a', { plannedStart: day('05'), plannedFinish: day('06') }), item('b', { plannedStart: day('19'), plannedFinish: day('23'), milestoneDue: day('16') })],
            edges('a>b'),
        );
        const why = w.whyItem('b');
        expect(path(why.steps)).toEqual(['b:START_DATE']);
        expect(why.steps[0]).toMatchObject({ start: day('19'), freeFrom: day('07') });
        expect(why.missed).toEqual([{ deadline: 'MILESTONE', date: day('16'), days: 5, passed: false }]);
    });

    it('a start date on the very day the blocker lets go holds it too', () => {
        const w = read(
            [item('a', { plannedStart: day('05'), plannedFinish: day('06') }), item('b', { plannedStart: day('07'), plannedFinish: day('07'), projectDue: day('06') })],
            edges('a>b'),
        );
        expect(w.whyItem('b').steps.at(-1)).toMatchObject({ reason: 'BLOCKED', blocker: 'a', startDateToo: true });
    });

    it('an item that has run past its dates is the cause, with the day its length ran out', () => {
        const w = read(
            [
                item('a', { status: 'started', actualStart: toEpochDay('2025-12-22'), plannedStart: toEpochDay('2025-12-22'), plannedFinish: toEpochDay('2025-12-24') }),
                item('b', { plannedStart: toEpochDay('2025-12-29'), plannedFinish: TODAY }),
            ],
            edges('a>b'),
        );
        expect(w.whyItem('a')).toMatchObject({ state: 'LATE', finish: TODAY, missed: [{ deadline: 'DUE_DATE', passed: true }] });
        const why = w.whyItem('b');
        expect(path(why.steps)).toEqual(['a:OVERRUN', 'b:BLOCKED']);
        expect(why.steps[0]).toMatchObject({ lengthEnds: toEpochDay('2025-12-24'), finish: TODAY, startedLate: 0 });
        // Its due date is today: late by the plan, not yet by the calendar.
        expect(why.state).toBe('WILL_BE_LATE');
    });

    it('an item started after its start date says by how much', () => {
        const w = read([item('a', { status: 'started', actualStart: TODAY, plannedStart: toEpochDay('2025-12-30'), plannedFinish: day('02') })]);
        expect(w.whyItem('a').steps).toEqual([expect.objectContaining({ reason: 'IN_PROGRESS', startedLate: 3, lengthEnds: day('07'), finish: day('07') })]);
    });

    it('a started item no longer waits: its open blocker is not in the chain', () => {
        const w = read(
            [item('a', { plannedStart: day('05'), plannedFinish: day('30') }), item('b', { status: 'started', actualStart: TODAY, plannedStart: TODAY, plannedFinish: day('05'), milestoneDue: day('03') })],
            edges('a>b'),
        );
        expect(path(w.whyItem('b').steps)).toEqual(['b:IN_PROGRESS']);
    });

    it('a done blocker holds only when it ended today; one that ended before is not a cause', () => {
        const target = item('b', { plannedStart: toEpochDay('2025-12-29'), plannedFinish: toEpochDay('2025-12-30') });
        const done = (finish: number) => item('a', { status: 'done', actualStart: finish, actualFinish: finish });
        expect(path(read([done(toEpochDay('2025-12-31')), target], edges('a>b')).whyItem('b').steps)).toEqual(['b:NOT_STARTED']);
        const today = read([done(TODAY), target], edges('a>b')).whyItem('b');
        expect(path(today.steps)).toEqual(['a:FINISHED', 'b:BLOCKED']);
        expect(today.steps[1]).toMatchObject({ start: day('05'), gap: { from: day('03'), to: day('04'), weekend: 2 } });
    });

    it('a blocker without dates counts as no time and is said to', () => {
        const w = read([item('a'), item('b', { plannedStart: toEpochDay('2025-12-29'), plannedFinish: toEpochDay('2025-12-30') })], edges('a>b'));
        expect(w.whyItem('b').steps).toEqual([expect.objectContaining({ id: 'b', reason: 'NOT_STARTED', undatedBlockers: ['a'] })]);
    });

    it('an item without dates between two others passes the wait on and takes no time', () => {
        const w = read(
            [item('a', { plannedStart: day('05'), plannedFinish: day('09') }), item('m'), item('b', { plannedFinish: day('06') })],
            edges('a>m', 'm>b'),
        );
        const why = w.whyItem('b');
        expect(path(why.steps)).toEqual(['a:START_DATE', 'm:BLOCKED', 'b:BLOCKED']);
        expect(why.steps[1]).toMatchObject({ workingDays: 0, start: day('12'), finish: day('12') });
        expect(why.steps[2]).toMatchObject({ start: day('12'), gap: null, undatedBlockers: [] });
    });

    it('two dates the wrong way round: the engine reads the due date alone, and so does the reason', () => {
        const w = read([item('a', { plannedStart: day('20'), plannedFinish: toEpochDay('2025-12-30') })]);
        expect(path(w.whyItem('a').steps)).toEqual(['a:NOT_STARTED']);
    });
});

describe('why an item is late: parents', () => {
    it('a parent ends with its last sub-item, and a relation of a parent holds its sub-items', () => {
        const w = read(
            [
                item('p', { plannedFinish: day('07') }),
                item('p1', { parentId: 'p', plannedStart: day('05'), plannedFinish: day('06') }),
                item('p2', { parentId: 'p', plannedStart: day('05'), plannedFinish: day('09') }),
                item('q'),
                item('q1', { parentId: 'q', plannedFinish: day('08') }),
            ],
            edges('p>q'),
        );
        expect(path(w.whyItem('p').steps)).toEqual(['p2:START_DATE', 'p:SUB_ITEM']);
        const why = w.whyItem('q1');
        expect(path(why.steps)).toEqual(['p2:START_DATE', 'q1:BLOCKED']);
        // The relation was drawn between the two parents.
        expect(why.steps[1]).toMatchObject({ blocker: 'p2', relation: { from: 'p', to: 'q' } });
        expect(path(w.chainTo('q'))).toEqual(['p2:START_DATE', 'q1:BLOCKED', 'q:SUB_ITEM']);
    });

    it('a parent past its due date whose sub-items are all done is only waiting to be closed', () => {
        const done = { status: 'done' as const, actualStart: toEpochDay('2025-12-22'), actualFinish: toEpochDay('2025-12-23') };
        const w = read([item('p', { plannedFinish: toEpochDay('2025-12-30') }), item('p1', { parentId: 'p', ...done })]);
        expect(w.whyItem('p')).toMatchObject({ state: 'LATE', missed: [{ days: 3, passed: true }], steps: [{ id: 'p', reason: 'SUB_ITEMS_DONE' }] });
    });

    it('a parent none of whose sub-items has dates has no dates', () => {
        const w = read([item('p', { plannedFinish: toEpochDay('2025-12-30') }), item('p1', { parentId: 'p' })]);
        expect(w.whyItem('p')).toEqual({ id: 'p', state: 'NO_DATES', finish: null, missed: [], steps: [], affected: null });
    });
});

describe('why an item is late: the other answers', () => {
    it('says plainly when nothing makes it late, when it has nothing to be late for, no dates, or is closed', () => {
        const w = read([
            item('onTime', { plannedStart: day('05'), plannedFinish: day('06') }),
            item('startOnly', { plannedStart: day('05') }),
            item('bare', { milestoneDue: day('05') }),
            item('done', { status: 'done', actualStart: day('01'), actualFinish: day('02'), plannedFinish: toEpochDay('2025-12-01') }),
        ]);
        expect(w.whyItem('onTime')).toMatchObject({ state: 'ON_TIME', steps: [], finish: day('06') });
        expect(w.whyItem('startOnly')).toMatchObject({ state: 'NO_DEADLINE', steps: [], finish: day('05') });
        expect(w.whyItem('bare')).toMatchObject({ state: 'NO_DATES', finish: null });
        expect(w.whyItem('done')).toMatchObject({ state: 'CLOSED', steps: [] });
    });

    it('an item on time by its own dates that makes a later one miss its milestone says which', () => {
        const w = read(
            [
                item('a', { plannedStart: day('05'), plannedFinish: day('09') }),
                item('b', { plannedStart: day('12'), plannedFinish: day('13') }),
                item('c', { plannedStart: day('14'), plannedFinish: day('16'), milestoneDue: day('14') }),
            ],
            edges('a>b', 'b>c'),
        );
        const why = w.whyItem('a');
        expect(why).toMatchObject({ state: 'HOLDS_UP', missed: [], affected: { id: 'c', finish: day('16'), missed: [{ deadline: 'MILESTONE', days: 2 }] } });
        expect(path(why.steps)).toEqual(['a:START_DATE']);
    });

    it('holds a "what if" to the due date it was given, not to the one in the copy', () => {
        const w = read([item('a', { plannedStart: day('05'), plannedFinish: day('07') })]);
        expect(w.whyItem('a').state).toBe('ON_TIME');
        expect(w.whyItem('a', day('06')).missed).toEqual([{ deadline: 'DUE_DATE', date: day('06'), days: 1, passed: false }]);
    });
});

describe('why a milestone is late', () => {
    const due = day('08');
    const late = (id: string, start: string, finish: string, over: Partial<ScheduleItem> = {}) => item(id, { milestoneDue: due, plannedStart: day(start), plannedFinish: day(finish), ...over });

    it('explains the item that ends last and lists the others, a parent once', () => {
        const w = read([
            late('a', '05', '09'),
            late('b', '05', '13'),
            late('p', '05', '08'),
            late('p1', '05', '12', { parentId: 'p' }),
            late('fine', '05', '07'),
            item('bare', { milestoneDue: due }),
        ]);
        const why = w.whyMilestone(due, ['a', 'b', 'p', 'p1', 'fine', 'bare']);
        expect(why).toMatchObject({ state: 'WILL_BE_LATE', finish: day('13'), undated: ['bare'] });
        expect(why.late).toEqual([
            { id: 'b', finish: day('13'), days: 3 },
            { id: 'p1', finish: day('12'), days: 2 },
            { id: 'a', finish: day('09'), days: 1 },
        ]);
        expect(path(why.steps)).toEqual(['b:START_DATE']);
    });

    it('answers the other states', () => {
        const w = read([late('a', '05', '07'), item('bare', { milestoneDue: due }), late('done', '05', '09', { status: 'done', actualFinish: day('09') })]);
        expect(w.whyMilestone(due, ['a', 'bare']).state).toBe('ON_TIME');
        expect(w.whyMilestone(due, ['bare'])).toMatchObject({ state: 'NO_DATES', finish: null, undated: ['bare'] });
        expect(w.whyMilestone(due, ['done']).state).toBe('CLOSED');
        expect(w.whyMilestone(due, []).state).toBe('CLOSED');
        expect(w.whyMilestone(null, ['a']).state).toBe('NO_DEADLINE');
    });
});

describe('what if: the dates a change stands for', () => {
    const cal = compileCalendar(WEEK);
    const dates = (it: ScheduleItem, change: Parameters<typeof whatIfDates>[3]) => {
        const w = read([it]);
        return whatIfDates(it, w.placed.get(it.id)!, cal, change);
    };
    const both = item('a', { plannedStart: day('05'), plannedFinish: day('07') });

    it('a length keeps the start date, else the due date, else starts where the engine puts it', () => {
        expect(dates(both, { days: 6 })).toEqual({ startDate: day('05'), dueDate: day('12') });
        expect(dates(item('a', { plannedFinish: day('12') }), { days: 3 })).toEqual({ startDate: day('08'), dueDate: day('12') });
        expect(dates(item('a'), { days: 2 })).toEqual({ startDate: TODAY, dueDate: day('05') });
    });

    it('a start date moves the item and keeps its length', () => {
        expect(dates(both, { startDate: day('08') })).toEqual({ startDate: day('08'), dueDate: day('12') });
        expect(dates(item('a', { plannedStart: day('05') }), { startDate: day('08') })).toEqual({ startDate: day('08'), dueDate: null });
    });

    it('a due date keeps the start date; one before it takes the start with it', () => {
        expect(dates(both, { dueDate: day('09') })).toEqual({ startDate: day('05'), dueDate: day('09') });
        expect(dates(item('a', { plannedStart: day('12'), plannedFinish: day('14') }), { dueDate: day('09') })).toEqual({ startDate: day('07'), dueDate: day('09') });
        expect(dates(item('a', { plannedFinish: day('14') }), { dueDate: day('09') })).toEqual({ startDate: null, dueDate: day('09') });
    });

    it('offers no start date on a started item, and nothing on a done one or a parent', () => {
        const w = read([
            both,
            item('s', { status: 'started', actualStart: TODAY }),
            item('d', { status: 'done', actualFinish: TODAY }),
            item('p'),
            item('p1', { parentId: 'p', plannedFinish: day('06') }),
        ]);
        const of = (id: string) => whatIfFields(w.input.items.find((i) => i.id === id)!, w.placed.get(id)!);
        expect(of('a')).toEqual(['days', 'startDate', 'dueDate']);
        expect(of('s')).toEqual(['days', 'dueDate']);
        expect(of('d')).toEqual([]);
        expect(of('p')).toEqual([]);
    });
});

// ── Random graphs ──────────────────────────────────────────────────────

const AS_OF = 20_454;
const itemId = (i: number) => `i${String(i).padStart(2, '0')}`;

function drawInput(d: Draw, shape: { calendars: number; parents: boolean }): ScheduleInput {
    const calendars = Array.from({ length: shape.calendars }, (_, i): CalendarSpec => ({
        id: `c${i}`,
        workingWeekdays: d.uniqueInts(1, 7, 1, 7) as IsoWeekday[],
        holidays: d.uniqueInts(AS_OF - 30, AS_OF + 200, 0, 12),
    }));
    const drawDay = () => (d.chance(0.25) ? null : d.int(AS_OF - 20, AS_OF + 40));
    const n = d.int(2, 25);
    const items = Array.from({ length: n }, (_, i): ScheduleItem => {
        const status = d.pick(['open', 'open', 'open', 'started', 'done'] as const);
        const actualStart = d.int(AS_OF - 30, AS_OF);
        return {
            id: itemId(i),
            calendarId: `c${d.int(0, calendars.length - 1)}`,
            parentId: !shape.parents || i === 0 || d.chance(2 / 3) ? null : itemId(d.int(0, i - 1)),
            plannedStart: drawDay(),
            plannedFinish: drawDay(),
            status,
            actualStart: status === 'open' ? null : actualStart,
            actualFinish: status === 'done' ? Math.min(AS_OF, actualStart + d.int(0, 10)) : null,
            milestoneDue: drawDay(),
            projectDue: d.chance(0.5) ? null : drawDay(),
        };
    });
    const rank = d.shuffle(items.map((_, i) => i));
    const relations = new Map<string, ScheduleEdge>();
    for (let k = d.int(n, n * 2); k > 0; k -= 1) {
        const a = d.int(0, n - 1);
        const b = d.int(0, n - 1);
        if (a === b) continue;
        const [x, y] = rank[a]! < rank[b]! ? [a, b] : [b, a];
        relations.set(`${x}>${y}`, { from: itemId(x), to: itemId(y) });
    }
    return { asOf: AS_OF, calendars, items, edges: [...relations.values()] };
}

describe('why an item is late: random graphs, held to the engine', () => {
    it('the chain ends on the day the engine computed, and each step starts where its reason says', () => {
        const met = new Map<string, number>();
        holds(400, (d) => {
            const input = drawInput(d, { calendars: d.int(1, 3), parents: true });
            const result = computeSchedule(input);
            if (!result.ok) return 'skip';
            const { chainTo } = readSchedule(input, result);
            const placed = new Map(result.items.map((i) => [i.id, i]));
            const cals = new Map(input.calendars.map((c) => [c.id, compileCalendar(c)]));
            for (const it of input.items) {
                const steps = chainTo(it.id);
                if (steps.length === 0) {
                    // Only a parent the engine places nowhere has nothing to say.
                    expect(placed.get(it.id)).toMatchObject({ summary: true, unscheduled: true });
                    continue;
                }
                const last = steps.at(-1)!;
                expect([last.id, last.start, last.finish]).toEqual([it.id, placed.get(it.id)!.earliestStart, placed.get(it.id)!.earliestFinish]);
                expect(new Set(steps.map((s) => s.id)).size).toBe(steps.length);
                steps.forEach((s, i) => {
                    met.set(s.reason, (met.get(s.reason) ?? 0) + 1);
                    const cal = cals.get(input.items.find((x) => x.id === s.id)!.calendarId)!;
                    const before = steps[i - 1];
                    expect(s.blocker).toBe(before?.id ?? null);
                    if (s.reason === 'BLOCKED') {
                        const release = before!.workingDays > 0 ? before!.finish + 1 : before!.start;
                        expect(nextWorkingDay(cal, release)).toBe(s.start);
                        expect(s.gap === null ? s.start : s.gap.from).toBe(release);
                    } else if (s.reason === 'SUB_ITEM') expect(s.finish).toBe(before!.finish);
                    else if (s.reason === 'NOT_STARTED') expect(nextWorkingDay(cal, AS_OF)).toBe(s.start);
                    else if (s.reason === 'START_DATE') expect(s.freeFrom).toBeLessThan(s.start);
                    if (s.gap) {
                        for (let x = s.gap.from; x <= s.gap.to; x += 1) expect(isWorkingDay(cal, x)).toBe(false);
                        expect(s.gap.weekend + s.gap.holidays.length).toBe(s.gap.to - s.gap.from + 1);
                    }
                });
            }
        });
        // Every reason but the last was met often, or the graphs prove little about it.
        for (const reason of ['BLOCKED', 'START_DATE', 'NOT_STARTED', 'IN_PROGRESS', 'OVERRUN', 'FINISHED', 'SUB_ITEM']) expect(met.get(reason) ?? 0).toBeGreaterThan(50);
    });

    it('an answer says "late" exactly where the engine or the due date does, and never leaves a late item unexplained', () => {
        holds(400, (d) => {
            const input = drawInput(d, { calendars: d.int(1, 3), parents: true });
            const result = computeSchedule(input);
            if (!result.ok) return 'skip';
            const { whyItem } = readSchedule(input, result);
            const cals = new Map(input.calendars.map((c) => [c.id, compileCalendar(c)]));
            for (const p of result.items) {
                const it = input.items.find((x) => x.id === p.id)!;
                const why = whyItem(p.id);
                const late = ['LATE', 'WILL_BE_LATE', 'HOLDS_UP'].includes(why.state);
                if (it.status === 'done') {
                    expect(why.state).toBe('CLOSED');
                    continue;
                }
                const pastDue = !p.unscheduled && it.plannedFinish !== null && p.earliestFinish > it.plannedFinish;
                if (p.lateDays > 0 || pastDue) expect(late).toBe(true);
                expect(why.steps.length > 0).toBe(late);
                // The two deadlines the engine measures, by its own count.
                for (const m of why.missed) {
                    if (why.steps.at(-1)!.reason !== 'SUB_ITEMS_DONE') expect(m.days).toBe(workingDayDiff(cals.get(it.calendarId)!, m.date, p.earliestFinish));
                    if (m.deadline !== 'DUE_DATE' && !p.summary) expect(p.conflicts).toContain(m.deadline === 'MILESTONE' ? 'MISSES_MILESTONE_DUE_DATE' : 'MISSES_PROJECT_DUE_DATE');
                }
                if (why.state === 'HOLDS_UP') expect(why.affected!.missed.length).toBeGreaterThan(0);
            }
        });
    });

    it('without the first cause the item ends earlier, unless something else held it just as long', () => {
        let moved = 0;
        let tied = 0;
        holds(500, (d) => {
            // One calendar: over two, a day saved on one can be a day off on the other.
            const input = drawInput(d, { calendars: 1, parents: false });
            const result = ok(computeSchedule(input));
            const { chainTo } = readSchedule(input, result);
            for (const it of input.items.filter((i) => i.status === 'open')) {
                const steps = chainTo(it.id);
                const first = steps[0]!;
                const at = (items: ScheduleItem[]) => ok(computeSchedule({ ...input, items })).items.find((i) => i.id === it.id)!.earliestFinish;
                const without = (change: Partial<ScheduleItem>) => at(input.items.map((i) => (i.id === first.id ? { ...i, ...change } : i)));
                const before = steps.at(-1)!.finish;
                if (steps.length === 1) {
                    if (first.reason !== 'START_DATE') continue;
                    // The person's date moved to the day the answer says is free; the length stays.
                    const cal = compileCalendar(input.calendars[0]!);
                    const dates = whatIfDates(it, result.items.find((i) => i.id === it.id)!, cal, { startDate: first.freeFrom! });
                    expect(without({ plannedStart: dates.startDate, plannedFinish: dates.dueDate })).toBeLessThan(before);
                    moved += 1;
                    continue;
                }
                if (steps.every((s) => s.tied.length === 0 && !s.startDateToo)) {
                    expect(without({ status: 'done', actualStart: AS_OF - 1, actualFinish: AS_OF - 1 })).toBeLessThan(before);
                    moved += 1;
                }
                // Something else holds a step just as long: without the relation the answer names, it starts no earlier.
                for (const s of steps.filter((x) => x.tied.length > 0 || x.startDateToo)) {
                    const edges = input.edges.filter((e) => e.from !== s.blocker || e.to !== s.id);
                    expect(edges).toHaveLength(input.edges.length - 1);
                    expect(ok(computeSchedule({ ...input, edges })).items.find((i) => i.id === s.id)!.earliestStart).toBe(s.start);
                    tied += 1;
                }
            }
        });
        expect(moved).toBeGreaterThan(300);
        expect(tied).toBeGreaterThan(50);
    });
});
