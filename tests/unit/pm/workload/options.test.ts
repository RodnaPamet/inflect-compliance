/**
 * Ways to rebalance (Islestone module A21b; Islestone's
 * `tests/unit/domain/workload-options.test.ts`, sub-phase 3.5c and its owner
 * decision 299, same licensor): an "Assign to" option never names someone who
 * would go over in any week of the item's placement, nor anyone off the item's
 * project; a "Move dates" option moves later only, keeps the item's working-day
 * duration and brings the person within capacity in every week it covers, and no
 * earlier move would; options are worked out only for an over-capacity week;
 * computing them changes nothing it was given. The properties draw their inputs
 * from fixed seeds (`tests/helpers/pm-seeded-random.ts`).
 */
import { defaultCalendar, fromEpochDay, toEpochDay, workingDaysInclusive } from '@/app-layer/domain/pm/schedule/calendar';
import { movePlannedDates } from '@/app-layer/domain/pm/schedule/move';
import { placeItem, remainingMinutes } from '@/app-layer/domain/pm/workload/allocation';
import { fitsEveryWeek, planRebalance, REBALANCE_LIMITS, type RebalanceInput, type RebalancePerson } from '@/app-layer/domain/pm/workload/options';
import type { WorkloadItemSpec } from '@/app-layer/domain/pm/workload/workload';
import { UNSEEN_PROJECT } from '@/app-layer/domain/pm/unseen-projects';
import { proposeDates } from '@/lib/pm/work-items/reschedule';
import { holds, type Draw } from '../../../helpers/pm-seeded-random';

const day = toEpochDay;
const MON = day('2026-12-07');
const cal = defaultCalendar();
const WEEKS = 30;
const calendarOfTeam = () => ({ calendar: cal, today: MON });

function item(id: string, assigneeId: string, projectId: string, startDate: string | null, dueDate: string | null, estimateMinutes: number): WorkloadItemSpec {
    return { id, assigneeId, projectId, teamId: 't1', startDate: startDate ? day(startDate) : null, dueDate: dueDate ? day(dueDate) : null, estimateMinutes, spentMinutes: null };
}
const flat = (minutes: number) => new Array<number>(WEEKS).fill(minutes);

function input(person: RebalancePerson, others: RebalancePerson[] | null, extra: Partial<RebalanceInput> = {}): RebalanceInput {
    return { firstMonday: MON, weekCount: WEEKS, cellWeek: MON, person, wholeDaysOff: [], others, calendarOfTeam, offer: { assign: true, moveDates: true }, ...extra };
}

describe('the move rule', () => {
    it('is the timeline\'s: proposeDates moves through it', () => {
        const steps = [1, 2, 5, 6, 12];
        const moved = steps.map((days) => movePlannedDates({ startDate: day('2026-12-09'), dueDate: day('2026-12-15') }, cal, days));
        const proposed = steps.map((days) => proposeDates({ startDate: '2026-12-09', dueDate: '2026-12-15' }, cal, 'move', days));
        expect(proposed).toEqual(moved.map((m) => ({ startDate: fromEpochDay(m.startDate!), dueDate: fromEpochDay(m.dueDate!) })));
        expect(moved.map((m) => workingDaysInclusive(cal, m.startDate!, m.dueDate!))).toEqual(steps.map(() => 5));
    });
});

describe('an over-capacity week', () => {
    // Ana: 30h and 20h this week against 40h, over by 10h.
    const ana: RebalancePerson = {
        userId: 'ana',
        name: 'Ana',
        capacity: flat(2400),
        items: [item('a', 'ana', 'p1', '2026-12-07', '2026-12-11', 1800), item('b', 'ana', 'p1', '2026-12-07', '2026-12-11', 1200)],
    };
    const bo: RebalancePerson = { userId: 'bo', name: 'Bo', capacity: flat(2400), items: [item('bo1', 'bo', 'p1', '2026-12-07', '2026-12-11', 600)] };
    const cy: RebalancePerson = { userId: 'cy', name: 'Cy', capacity: flat(2400), items: [item('cy1', 'cy', 'p1', '2026-12-07', '2026-12-11', 2000)] };
    const dee: RebalancePerson = { userId: 'dee', name: 'Dee', capacity: flat(2400), items: [item('dee1', 'dee', 'p2', '2026-12-07', '2026-12-11', 60)] };

    it('lists the largest items first and names who on the project has room, most free first', () => {
        const plan = planRebalance(input(ana, [bo, cy, dee]))!;
        expect(plan.items.map((i) => [i.itemId, i.minutes])).toEqual([
            ['a', 1800],
            ['b', 1200],
        ]);
        // Bo (30h free) takes either; Cy (6h 40m free) neither; Dee is not on the project.
        expect(plan.items[0]!.assignTo).toEqual([{ userId: 'bo', name: 'Bo', freeMinutes: 1800 }]);
        expect(plan.items[1]!.assignTo).toEqual([{ userId: 'bo', name: 'Bo', freeMinutes: 1800 }]);
    });

    it('moves an item to the earliest later dates that fit, keeping its five working days', () => {
        const plan = planRebalance(input(ana, [bo]))!;
        // A moved by one working day puts 24h in this week (44h); by two, 18h (38h): Wednesday to next Tuesday.
        expect(plan.items[0]!.moveTo).toEqual({ startDate: day('2026-12-09'), dueDate: day('2026-12-15'), from: day('2026-12-09'), to: day('2026-12-15') });
    });

    it('offers only what the viewer could write', () => {
        const assignOnly = planRebalance(input(ana, [bo], { offer: { assign: true, moveDates: false } }))!;
        expect(assignOnly.items.every((i) => i.moveTo === null)).toBe(true);
        const datesOnly = planRebalance(input(ana, [bo], { offer: { assign: false, moveDates: true } }))!;
        expect(datesOnly.items.every((i) => i.assignTo.length === 0 && i.moveTo !== null)).toBe(true);
        // The others' work unknown: nobody named, dates still worked out.
        const unknown = planRebalance(input(ana, null))!;
        expect(unknown.items.every((i) => i.assignTo.length === 0 && i.moveTo !== null)).toBe(true);
    });

    it('names an item due on a whole day off', () => {
        const plan = planRebalance(input(ana, [bo], { wholeDaysOff: [day('2026-12-11')] }))!;
        expect(plan.dueDuringTimeOff).toEqual([
            { itemId: 'a', dueDate: day('2026-12-11') },
            { itemId: 'b', dueDate: day('2026-12-11') },
        ]);
    });

    it('offers no way for work of a project the viewer does not see, and counts its hours (8.4b)', () => {
        const hidden: RebalancePerson = { ...ana, items: [ana.items[0]!, { ...ana.items[1]!, projectId: UNSEEN_PROJECT }] };
        const plan = planRebalance(input(hidden, [bo]))!;
        expect(plan.items.map((i) => i.itemId)).toEqual(['a']);
        // Over by the hidden hours alone: a by itself would fit, so the plan is about them too.
        expect(plan.items[0]!.moveTo).toEqual({ startDate: day('2026-12-09'), dueDate: day('2026-12-15'), from: day('2026-12-09'), to: day('2026-12-15') });
        // Another's hidden hours leave them as little room.
        const full: RebalancePerson = { ...bo, items: [...bo.items, item('h', 'bo', UNSEEN_PROJECT, '2026-12-07', '2026-12-11', 1800)] };
        expect(planRebalance(input(ana, [full]))!.items[0]!.assignTo).toEqual([]);
    });

    it('works out nothing for a week within capacity', () => {
        expect(planRebalance(input({ ...ana, capacity: flat(3000) }, [bo]))).toBeNull();
    });

    it('names at most three people, then by name', () => {
        const many = ['eve', 'fay', 'gus', 'hal'].map((u): RebalancePerson => ({ userId: u, name: u.toUpperCase(), capacity: flat(2400), items: [item(`${u}1`, u, 'p1', '2026-12-07', '2026-12-11', 60)] }));
        const plan = planRebalance(input(ana, many))!;
        expect(plan.items[0]!.assignTo.map((o) => o.userId)).toEqual(['eve', 'fay', 'gus']);
    });

    it('offers no one for an item that runs past the window', () => {
        const long = { ...ana, items: [...ana.items, item('long', 'ana', 'p1', '2026-12-07', '2028-01-07', 60_000)] };
        const plan = planRebalance(input(long, [bo]))!;
        const l = plan.items.find((i) => i.itemId === 'long')!;
        expect(l.assignTo).toEqual([]);
        expect(l.moveTo).toBeNull();
    });
});

// ─── Properties ────────────────────────────────────────────────────────────

const drawDay = (d: Draw) => (d.chance(0.2) ? null : MON + d.int(-20, 60));
const drawPerson = (d: Draw, userId: string): RebalancePerson => ({
    userId,
    name: userId,
    capacity: Array.from({ length: WEEKS }, () => d.int(0, 3000)),
    items: Array.from({ length: d.int(0, 6) }, (_, i) => ({
        id: `${userId}-${i}`,
        assigneeId: userId,
        projectId: d.pick(['p1', 'p2']),
        teamId: 't1',
        startDate: drawDay(d),
        dueDate: drawDay(d),
        estimateMinutes: d.int(0, 3000),
        spentMinutes: null,
    })),
});
const drawWorld = (d: Draw) => ({ person: drawPerson(d, 'me'), others: [drawPerson(d, 'o1'), drawPerson(d, 'o2'), drawPerson(d, 'o3')], cell: d.int(0, 8) });

const placementOf = (i: WorkloadItemSpec, dates = { startDate: i.startDate, dueDate: i.dueDate }) =>
    placeItem({ ...dates, remainingMinutes: remainingMinutes(i.estimateMinutes, i.spentMinutes) }, cal, MON, MON, WEEKS);
function allocationOf(p: RebalancePerson, without?: string): number[] {
    const placed = p.items.flatMap((i) => (i.id === without ? [] : (placementOf(i) ?? [])));
    return Array.from({ length: WEEKS }, (_, k) => placed.reduce((n, q) => n + q.weeks[k]!, 0));
}
type Placed = NonNullable<ReturnType<typeof placementOf>>;
/** Every week the placement covers holds it beside `allocated`, worked out without the module's own helper. */
const fits = (p: Placed, allocated: number[], capacity: readonly number[]) =>
    allocated.every((minutes, k) => MON + 7 * k + 6 < p.from || MON + 7 * k > p.to || minutes + p.weeks[k]! <= capacity[k]!);

describe('properties', () => {
    it('never names someone who would go over in any week the item covers, nor anyone off its project', () => {
        let named = 0;
        holds(600, (d) => {
            const { person, others, cell } = drawWorld(d);
            const plan = planRebalance(input(person, others, { cellWeek: MON + 7 * cell }));
            if (!plan) return 'skip';
            return plan.items.every((opt) => {
                const x = person.items.find((i) => i.id === opt.itemId)!;
                const p = placementOf(x)!;
                named += opt.assignTo.length;
                return (
                    opt.assignTo.length <= REBALANCE_LIMITS.assignees &&
                    opt.assignTo.every((a) => {
                        const o = others.find((q) => q.userId === a.userId)!;
                        const onProject = o.items.some((i) => i.projectId === x.projectId && (placementOf(i)?.weeks.some((m) => m > 0) ?? false));
                        return onProject && fits(p, allocationOf(o), o.capacity);
                    })
                );
            });
        });
        // People were named, or the property proves nothing.
        expect(named).toBeGreaterThan(50);
    });

    it('moves later only, within capacity in every week it covers, and no earlier move fits', () => {
        let moves = 0;
        holds(600, (d) => {
            const { person, cell } = drawWorld(d);
            const plan = planRebalance(input(person, [], { cellWeek: MON + 7 * cell }));
            if (!plan) return 'skip';
            return plan.items.every((opt) => {
                const to = opt.moveTo;
                if (!to) return true;
                moves += 1;
                const x = person.items.find((i) => i.id === opt.itemId)!;
                const later = x.dueDate !== null ? to.dueDate! > x.dueDate : to.startDate! > x.startDate!;
                const sameEnds = (to.dueDate === null) === (x.dueDate === null) && (to.startDate === null) === (x.startDate === null);
                const without = allocationOf(person, x.id);
                const p = placementOf(x, { startDate: to.startDate, dueDate: to.dueDate })!;
                const earlierFits = (): boolean => {
                    for (let days = 1; ; days += 1) {
                        const earlier = movePlannedDates({ startDate: x.startDate, dueDate: x.dueDate }, cal, days);
                        if (earlier.startDate === to.startDate && earlier.dueDate === to.dueDate) return false;
                        const q = placementOf(x, earlier)!;
                        if (q.reason !== 'OVERDUE' && fitsEveryWeek({ firstMonday: MON, weekCount: WEEKS }, q, without, person.capacity)) return true;
                    }
                };
                return later && sameEnds && p.reason !== 'OVERDUE' && fits(p, without, person.capacity) && !earlierFits();
            });
        });
        expect(moves).toBeGreaterThan(50);
    });

    it('is worked out only for an over-capacity week, its items most minutes first, and changes nothing it was given', () => {
        holds(600, (d) => {
            const { person, others, cell } = drawWorld(d);
            const before = JSON.stringify({ person, others });
            const plan = planRebalance(input(person, others, { cellWeek: MON + 7 * cell }));
            if (JSON.stringify({ person, others }) !== before) return false;
            if (allocationOf(person)[cell]! <= person.capacity[cell]!) return plan === null;
            if (!plan) return false;
            const minutes = plan.items.map((i) => i.minutes);
            return minutes.length <= REBALANCE_LIMITS.largest && minutes.every((m, k) => m > 0 && (k === 0 || m <= minutes[k - 1]!));
        });
    });
});
