/**
 * The PM module's scheduling engine: its properties (Islestone module A14;
 * Islestone's `tests/unit/domain/schedule-properties.test.ts`, same licensor;
 * its H3, "cycles refused, results stable under input reordering"). Seeded
 * random inputs of up to thirty items on up to three calendars, with every
 * status, missing and reversed dates, deadlines and sub-items.
 */
import { compileCalendar, isWorkingDay, type CalendarSpec, type IsoWeekday } from '@/app-layer/domain/pm/schedule/calendar';
import { computeSchedule } from '@/app-layer/domain/pm/schedule/engine';
import type { ScheduleEdge, ScheduleInput, ScheduleItem, ScheduleResult } from '@/app-layer/domain/pm/schedule/types';
import { hasCycle, wouldCreateCycle } from '@/app-layer/domain/pm/work-item-graph';
import { holds, type Draw } from '../../helpers/pm-seeded-random';

const AS_OF = 20_454; // 2026-01-01
const RANGE = 90;

interface Shape {
    flat: boolean;
    status: 'any' | 'open';
    deadlines: boolean;
    maxDates: 0 | 1 | 2;
}

const drawCalendar = (d: Draw, id: string): CalendarSpec => ({
    id,
    workingWeekdays: d.uniqueInts(1, 7, 1, 7) as IsoWeekday[],
    holidays: d.uniqueInts(AS_OF - 30, AS_OF + 200, 0, 12),
});

/** A day in the window, or none one time in four. */
const drawDay = (d: Draw): number | null => (d.chance(0.25) ? null : d.int(AS_OF - 20, AS_OF + RANGE));

const itemId = (i: number) => `i${String(i).padStart(2, '0')}`;

/** An input whose edges form no cycle: each goes forward in a random order of the items. */
function drawInput(d: Draw, shape: Shape): ScheduleInput {
    const calendars = Array.from({ length: d.int(1, 3) }, (_, i) => drawCalendar(d, `c${i}`));
    const n = d.int(1, 30);
    const items = Array.from({ length: n }, (_, i): ScheduleItem => {
        const status = shape.status === 'open' ? 'open' : d.pick(['open', 'open', 'started', 'done'] as const);
        const actualStart = d.int(AS_OF - 30, AS_OF);
        return {
            id: itemId(i),
            calendarId: `c${d.int(0, calendars.length - 1)}`,
            parentId: shape.flat || i === 0 || d.chance(1 / 3) ? null : itemId(d.int(0, i - 1)),
            plannedStart: shape.maxDates === 0 ? null : drawDay(d),
            plannedFinish: shape.maxDates < 2 ? null : drawDay(d),
            status,
            actualStart: status === 'open' ? null : actualStart,
            actualFinish: status === 'done' ? actualStart + d.int(0, 10) : null,
            milestoneDue: shape.deadlines ? drawDay(d) : null,
            projectDue: shape.deadlines ? drawDay(d) : null,
        };
    });
    const rank = d.shuffle(items.map((_, i) => i));
    const seen = new Set<string>();
    const edges: ScheduleEdge[] = [];
    for (let k = d.int(0, n * 2); k > 0; k -= 1) {
        const a = d.int(0, n - 1);
        const b = d.int(0, n - 1);
        if (a === b) continue;
        const [x, y] = rank[a]! < rank[b]! ? [a, b] : [b, a];
        const key = `${x}>${y}`;
        if (seen.has(key)) continue;
        seen.add(key);
        edges.push({ from: items[x]!.id, to: items[y]!.id });
    }
    return { asOf: AS_OF, calendars, items, edges };
}

const ANY: Shape = { flat: false, status: 'any', deadlines: true, maxDates: 2 };
const FLAT: Shape = { flat: true, status: 'any', deadlines: true, maxDates: 2 };
const FLAT_OPEN: Shape = { flat: true, status: 'open', deadlines: false, maxDates: 2 };

function okItems(r: ScheduleResult) {
    if (!r.ok) throw new Error(JSON.stringify(r));
    return new Map(r.items.map((i) => [i.id, i]));
}

const pairsOf = (edges: readonly ScheduleEdge[]) => edges.map((e) => [e.from, e.to] as const);

describe('computeSchedule: cycles', () => {
    it('items with no sub-items and no cycle are never refused', () => {
        holds(300, (d) => computeSchedule(drawInput(d, FLAT)).ok);
    });

    it('one back edge is refused, and the cycle named is a real cycle of the input', () => {
        holds(300, (d) => {
            const input = drawInput(d, { ...FLAT_OPEN, maxDates: 0 });
            if (input.edges.length === 0) return 'skip';
            const e = d.pick(input.edges);
            const back = { from: e.to, to: e.from };
            const r = computeSchedule({ ...input, edges: [...input.edges, back] });
            if (r.ok || r.error !== 'CYCLE') return false;
            const all = new Set([...input.edges, back].map((x) => `${x.from}>${x.to}`));
            return r.cycle.length > 0 && r.cycle.every((id, i) => all.has(`${id}>${r.cycle[(i + 1) % r.cycle.length]}`));
        });
    });

    it('refuses exactly when the relation usecase would (wouldCreateCycle), and exactly the cyclic graphs (hasCycle)', () => {
        let refusals = 0;
        holds(500, (d) => {
            const input = drawInput(d, { ...FLAT_OPEN, maxDates: 0 });
            const from = d.pick(input.items).id;
            const to = d.pick(input.items).id;
            const edges = [...input.edges, { from, to }];
            const r = computeSchedule({ ...input, edges });
            const refused = !r.ok && r.error === 'CYCLE';
            if (refused) refusals += 1;
            return refused === wouldCreateCycle(pairsOf(input.edges), from, to) && refused === hasCycle(pairsOf(edges));
        });
        // Both answers were met, or the comparison proves nothing.
        expect(refusals).toBeGreaterThan(50);
        expect(refusals).toBeLessThan(450);
    });
});

describe('computeSchedule: determinism', () => {
    it('shuffling items, edges, calendars and holidays gives the same result', () => {
        holds(300, (d) => {
            const input = drawInput(d, ANY);
            const shuffled: ScheduleInput = {
                asOf: input.asOf,
                calendars: d.shuffle(input.calendars).map((c) => ({ ...c, holidays: d.shuffle(c.holidays), workingWeekdays: d.shuffle(c.workingWeekdays) })),
                items: d.shuffle(input.items),
                edges: d.shuffle(input.edges),
            };
            expect(computeSchedule(shuffled)).toEqual(computeSchedule(input));
        });
    });

    it('every number is a whole number, and every item passed is in the result once, sorted by id', () => {
        holds(300, (d) => {
            const input = drawInput(d, ANY);
            const r = computeSchedule(input);
            if (!r.ok) return 'skip';
            const nums = r.items.flatMap((i) => [i.earliestStart, i.earliestFinish, i.latestStart, i.latestFinish, i.totalFloat, i.freeFloat, i.lateDays, i.durationDays]);
            return JSON.stringify(r.items.map((i) => i.id)) === JSON.stringify(input.items.map((i) => i.id).sort()) && nums.every(Number.isInteger);
        });
    });
});

describe('computeSchedule: the passes', () => {
    it("is idempotent: writing each open item's earliest dates back as its plan changes nothing", () => {
        holds(300, (d) => {
            const input = drawInput(d, FLAT_OPEN);
            const first = okItems(computeSchedule(input));
            const replanned: ScheduleInput = {
                ...input,
                items: input.items.map((i) => {
                    const s = first.get(i.id)!;
                    return s.unscheduled ? i : { ...i, plannedStart: s.earliestStart, plannedFinish: s.earliestFinish };
                }),
            };
            const second = okItems(computeSchedule(replanned));
            return input.items.every(
                (i) => first.get(i.id)!.earliestStart === second.get(i.id)!.earliestStart && first.get(i.id)!.earliestFinish === second.get(i.id)!.earliestFinish,
            );
        });
    });

    it('adding an edge never makes an earliest start earlier', () => {
        holds(300, (d) => {
            const input = drawInput(d, FLAT);
            const from = d.pick(input.items).id;
            const to = d.pick(input.items).id;
            if (wouldCreateCycle(pairsOf(input.edges), from, to)) return 'skip';
            const before = okItems(computeSchedule(input));
            const after = okItems(computeSchedule({ ...input, edges: [...input.edges, { from, to }] }));
            return input.items.every((i) => after.get(i.id)!.earliestStart >= before.get(i.id)!.earliestStart);
        });
    });

    it('a later "today" never makes an earliest start earlier', () => {
        holds(300, (d) => {
            const input = drawInput(d, ANY);
            const before = computeSchedule(input);
            if (!before.ok) return 'skip';
            const b = okItems(before);
            const a = okItems(computeSchedule({ ...input, asOf: input.asOf + d.int(1, 60) }));
            return input.items.every((i) => a.get(i.id)!.earliestStart >= b.get(i.id)!.earliestStart);
        });
    });

    // With both dates, an item's duration is the working days its own planned
    // span holds, so a holiday inside that span shortens it; the property
    // holds for items whose duration a holiday cannot change (one date).
    it('a holiday never makes an earliest finish earlier (items with one date)', () => {
        holds(300, (d) => {
            const input = drawInput(d, { ...FLAT, maxDates: 1 });
            const holiday = d.int(AS_OF, AS_OF + RANGE);
            const b = okItems(computeSchedule(input));
            const calendars = input.calendars.map((c) => ({ ...c, holidays: [...c.holidays, holiday] }));
            const a = okItems(computeSchedule({ ...input, calendars }));
            return input.items.every((i) => i.status !== 'open' || a.get(i.id)!.earliestFinish >= b.get(i.id)!.earliestFinish);
        });
    });

    it('no earliest or latest date of an open item is a non-working day of its calendar', () => {
        holds(300, (d) => {
            const input = drawInput(d, ANY);
            const r = computeSchedule(input);
            if (!r.ok) return 'skip';
            const cals = new Map(input.calendars.map((c) => [c.id, compileCalendar(c)]));
            const items = new Map(input.items.map((i) => [i.id, i]));
            return r.items.every((s) => {
                const i = items.get(s.id)!;
                if (s.summary || i.status !== 'open') return true;
                const c = cals.get(i.calendarId)!;
                return [s.earliestStart, s.earliestFinish, s.latestStart, s.latestFinish].every((day) => isWorkingDay(c, day));
            });
        });
    });

    it('free float is never negative nor more than total float when that is positive', () => {
        holds(300, (d) => {
            const r = computeSchedule(drawInput(d, ANY));
            if (!r.ok) return 'skip';
            return r.items.every(
                (s) => s.summary || (s.freeFloat >= 0 && s.freeFloat <= Math.max(0, s.totalFloat) && (s.lateDays === 0 || s.lateDays === -s.totalFloat)),
            );
        });
    });
});

describe("computeSchedule: the critical path (Islestone's decision 198)", () => {
    it('with no deadlines: non-empty when open work is scheduled, every critical item has float 0, and a critical item finishes the schedule', () => {
        holds(300, (d) => {
            const input = drawInput(d, FLAT_OPEN);
            const r = computeSchedule(input);
            if (!r.ok) return false;
            const scheduled = r.items.filter((s) => !s.unscheduled || input.edges.some((e) => e.from === s.id || e.to === s.id));
            if (scheduled.length === 0) return r.items.every((s) => !s.critical);
            const critical = r.items.filter((s) => s.critical);
            return (
                critical.length > 0 &&
                critical.every((s) => s.totalFloat === 0) &&
                critical.some((s) => (s.durationDays > 0 ? s.earliestFinish : s.earliestStart) === r.finish)
            );
        });
    });

    it('a critical edge joins two critical items with no gap between them', () => {
        let edges = 0;
        holds(300, (d) => {
            const input = drawInput(d, FLAT);
            const r = computeSchedule(input);
            if (!r.ok) return false;
            const by = okItems(r);
            const cals = new Map(input.calendars.map((c) => [c.id, compileCalendar(c)]));
            const items = new Map(input.items.map((i) => [i.id, i]));
            edges += r.criticalEdges.length;
            return r.criticalEdges.every((e) => {
                const a = by.get(e.from)!;
                const b = by.get(e.to)!;
                if (!a.critical || !b.critical) return false;
                const c = cals.get(items.get(e.to)!.calendarId)!;
                let next = a.durationDays > 0 ? a.earliestFinish + 1 : a.earliestStart;
                while (!isWorkingDay(c, next)) next += 1;
                return b.earliestStart === next || items.get(e.to)!.status !== 'open';
            });
        });
        expect(edges).toBeGreaterThan(20);
    });

    it('with deadlines: the critical items share the least float, which is 0 or less', () => {
        holds(300, (d) => {
            const input = drawInput(d, ANY);
            const r = computeSchedule(input);
            if (!r.ok) return 'skip';
            const critical = r.items.filter((s) => s.critical);
            if (critical.length === 0) return 'skip';
            const least = critical[0]!.totalFloat;
            const live = new Set(input.items.filter((i) => i.status !== 'done').map((i) => i.id));
            const others = r.items.filter((s) => live.has(s.id) && !s.summary && !s.unscheduled);
            return least <= 0 && critical.every((s) => s.totalFloat === least) && others.every((s) => s.totalFloat >= least);
        });
    });
});

describe('the seeded generator', () => {
    it('repeats an input for its seed, and a property that skips everything fails', () => {
        const run = () => {
            const drawn: ScheduleInput[] = [];
            holds(5, (d) => void drawn.push(drawInput(d, ANY)));
            return drawn;
        };
        const first = run();
        expect(first).toHaveLength(5);
        expect(run()).toEqual(first);
        expect(first.some((i) => i.items.length > 5)).toBe(true);
        expect(() => holds(5, () => 'skip')).toThrow(/precondition held for only 0/);
        expect(() => holds(5, (d) => d.int(0, 9) < 0)).toThrow(/failed for seed 1$/);
    });
});
