/**
 * The PM module's timeline read model (Islestone module A15; Islestone's
 * `tests/unit/work-items/timeline-properties.test.ts`, same licensor, its
 * Hardening H3), over seeded random reads:
 *
 *   - the schedule the browser computes from a read does not depend on the
 *     order the server returned its rows, relations, calendars, milestones or
 *     projects in;
 *   - the compact answer (`encodeTimeline`) decodes to exactly the read it
 *     was made from, references and dates it cannot shorten included, and the
 *     schedule over it is unchanged;
 *   - a cycle among the rows is refused, naming a real one, the same one
 *     whatever the order;
 *   - what is left out of the engine's input: cancelled items and their
 *     relations, a parent that is not a scope row, a relation said twice.
 *
 * The engine's own properties are `schedule-properties.test.ts`.
 */
import type { WorkflowStateCategory } from '@prisma/client';

import { fromEpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import {
    computeTimelineSchedule,
    placeRowInTimeline,
    removeRowFromTimeline,
    scheduleInputOf,
    scheduleTimeline,
    withEdge,
    withoutEdge,
    withRowDates,
    type TimelineCalendar,
    type TimelineData,
    type TimelineEdge,
    type TimelineRow,
} from '@/lib/pm/work-items/timeline';
import { decodeTimeline, encodeTimeline, TIMELINE_ROW_COLUMNS, type TimelineWire } from '@/lib/pm/work-items/timeline-wire';

import { draw, holds, type Draw } from '../../helpers/pm-seeded-random';

const AS_OF = 20_514; // 2026-03-02, a Monday
const CATEGORIES: readonly WorkflowStateCategory[] = ['BACKLOG', 'UNSTARTED', 'UNSTARTED', 'STARTED', 'DONE', 'CANCELLED'];
const PROJECTS = [
    { id: 'p1', name: 'Platform', keyPrefix: 'PL', dueDate: fromEpochDay(AS_OF + 60), archived: false },
    { id: 'p2', name: 'Mobile', keyPrefix: 'MO', dueDate: null, archived: false },
];
const MILESTONES = [
    { id: 'm1', projectId: 'p1', name: 'Beta', dueDate: fromEpochDay(AS_OF + 25) },
    { id: 'm2', projectId: 'p2', name: 'Launch', dueDate: fromEpochDay(AS_OF + 40) },
];

const day = (offset: number | null) => (offset === null ? null : fromEpochDay(AS_OF + offset));
const idOf = (i: number) => `r${String(i).padStart(2, '0')}`;

function calendar(d: Draw, id: string, teamId: string | null): TimelineCalendar {
    return {
        id,
        teamId,
        timeZone: d.pick(['Europe/Sofia', 'Australia/Sydney', 'America/Santiago']),
        workingWeekdays: d.uniqueInts(1, 7, 1, 7) as TimelineCalendar['workingWeekdays'],
        holidays: d.uniqueInts(-20, 120, 0, 8).map((h) => day(h)!),
    };
}

/** A read whose relations all point forward along `order`, so none closes a cycle by itself. */
function drawRead(d: Draw): { data: TimelineData; order: number[] } {
    const n = d.int(1, 25);
    const calendars = [calendar(d, 'cal-ws', null), calendar(d, 'cal-t1', 't1'), calendar(d, 'cal-t2', 't2')];
    const projectOf = Array.from({ length: n }, () => d.int(0, 1));
    const rows = projectOf.map((p, i): TimelineRow => {
        const category = d.pick(CATEGORIES);
        const parent = i > 0 && d.chance(0.6) ? d.int(0, i - 1) : null;
        const start = d.chance(0.7) ? d.int(-20, 80) : null;
        const due = d.chance(0.75) ? (start ?? 0) + d.int(0, 12) : null;
        const actual = d.int(-30, 0);
        return {
            id: idOf(i),
            key: `${PROJECTS[p]!.keyPrefix}-${i + 1}`,
            title: `Item ${i + 1}`,
            projectId: PROJECTS[p]!.id,
            teamId: `t${p + 1}`,
            typeId: 'ty',
            stateCategory: category,
            assigneeId: d.chance(0.5) ? `u${d.int(1, 3)}` : null,
            // A parent in the same project only (a composite key holds that in the database).
            parentId: parent !== null && projectOf[parent] === p ? idOf(parent) : null,
            sortKey: `k${String((i * 7919) % 1000).padStart(3, '0')}${i}`,
            startDate: day(start),
            dueDate: day(due),
            actualStart: category === 'STARTED' || category === 'DONE' ? day(actual) : null,
            actualFinish: category === 'DONE' ? day(actual + 2) : null,
            milestoneId: d.chance(0.5) ? MILESTONES[p]!.id : null,
            calendarId: d.pick(calendars).id,
            version: d.int(1, 9),
            context: d.chance(0.1),
        };
    });
    const order = d.shuffle(Array.from({ length: n }, (_, i) => i));
    const edges: TimelineEdge[] = [];
    for (let k = d.int(0, n * 2); k > 0; k -= 1) {
        const [a, b] = [d.int(0, n - 1), d.int(0, n - 1)].sort((x, y) => x - y) as [number, number];
        // A pair may be drawn twice: two relation rows, one edge for the engine.
        if (a !== b) edges.push({ id: `e${k}`, fromId: idOf(order[a]!), toId: idOf(order[b]!) });
    }
    return {
        order,
        data: { asOf: fromEpochDay(AS_OF), rows, edges, calendars, milestones: MILESTONES, projects: PROJECTS, hiddenDependencies: d.int(0, 3), omittedContextRows: d.int(0, 3) },
    };
}

function reordered(d: Draw, data: TimelineData): TimelineData {
    return {
        ...data,
        rows: d.shuffle(data.rows),
        edges: d.shuffle(data.edges),
        calendars: d.shuffle(data.calendars).map((c) => ({ ...c, holidays: d.shuffle(c.holidays), workingWeekdays: d.shuffle(c.workingWeekdays) })),
        milestones: d.shuffle(data.milestones),
        projects: d.shuffle(data.projects),
    };
}

/** What the browser holds after the compact answer crossed the wire as JSON and was decoded. */
const overTheWire = (data: TimelineData): TimelineData => decodeTimeline(JSON.parse(JSON.stringify(encodeTimeline(data))) as TimelineWire);
/** The same read sent as plain objects. */
const plain = (data: TimelineData): TimelineData => JSON.parse(JSON.stringify(data)) as TimelineData;

describe('the schedule computed from a timeline read', () => {
    it('is the same whatever order the read arrives in', () => {
        holds(300, (d) => {
            const { data } = drawRead(d);
            expect(computeTimelineSchedule(reordered(d, data))).toEqual(computeTimelineSchedule(data));
        });
    });

    it('is drawn over mostly schedulable reads (a relation into a summary can close a cycle through its sub-items)', () => {
        const drawn = Array.from({ length: 200 }, (_, i) => drawRead(draw(3_101 + i)).data);
        expect(drawn.filter((data) => computeTimelineSchedule(data).ok).length).toBeGreaterThan(120);
    });

    it('runs once per answer, and never trusts a result the input already carries', () => {
        const { data } = drawRead(draw(418));
        const first = scheduleTimeline(data);
        expect(scheduleTimeline(data)).toBe(first);
        expect(scheduleTimeline(first)).toBe(first);
        const stale = { ...data, schedule: { ok: false as const, error: 'TOO_LARGE' as const, items: 0, limit: 0 } };
        expect(scheduleTimeline(stale).schedule).toEqual(computeTimelineSchedule(data));
        expect(Object.keys(scheduleTimeline(stale)).sort()).toEqual([...Object.keys(data), 'schedule'].sort());
    });

    it('leaves out cancelled items and their relations, a parent outside the scope, and a relation said twice', () => {
        const base = drawRead(draw(1)).data;
        const row = (id: string, over: Partial<TimelineRow>): TimelineRow => ({ ...base.rows[0]!, id, stateCategory: 'UNSTARTED', parentId: null, context: false, ...over });
        const data: TimelineData = {
            ...base,
            rows: [row('a', {}), row('b', { parentId: 'ctx' }), row('gone', { stateCategory: 'CANCELLED' }), row('ctx', { context: true }), row('child', { parentId: 'a' }), row('orphan', { parentId: 'elsewhere' })],
            edges: [
                { id: 'e1', fromId: 'b', toId: 'orphan' },
                { id: 'e2', fromId: 'b', toId: 'orphan' },
                { id: 'e3', fromId: 'gone', toId: 'b' },
            ],
        };
        const input = scheduleInputOf(data);
        expect(input.items.map((i) => [i.id, i.parentId])).toEqual([['a', null], ['b', null], ['ctx', null], ['child', 'a'], ['orphan', null]]);
        expect(input.edges).toEqual([{ from: 'b', to: 'orphan' }]);
        expect(input.calendars.map((c) => c.id)).toEqual([base.rows[0]!.calendarId]);
    });
});

describe('a cycle among the rows', () => {
    it('is refused, naming a real one, the same one whatever the order', () => {
        holds(300, (d) => {
            const { data } = drawRead(d);
            // Two rows the engine schedules as leaves (not cancelled, not a summary), joined both ways.
            const parents = new Set(data.rows.map((r) => r.parentId).filter(Boolean));
            const leaves = data.rows.filter((r) => r.stateCategory !== 'CANCELLED' && !parents.has(r.id));
            if (leaves.length < 2) return 'skip';
            const [a, b] = d.shuffle(leaves);
            const cyclic: TimelineData = {
                ...data,
                edges: [...data.edges, { id: 'back-1', fromId: a!.id, toId: b!.id }, { id: 'back-2', fromId: b!.id, toId: a!.id }],
            };
            const r = computeTimelineSchedule(cyclic);
            if (r.ok || r.error !== 'CYCLE') throw new Error(`expected CYCLE, got ${JSON.stringify(r).slice(0, 200)}`);
            // Each item named blocks the next through a relation passed to the engine, from it or a summary above it to the
            // next or a summary above that (a relation into a summary applies to its sub-items).
            const input = scheduleInputOf(cyclic);
            const parentOf = new Map(input.items.map((i) => [i.id, i.parentId]));
            const selfAndAbove = (x: string) => {
                const out = new Set<string>();
                for (let at: string | null | undefined = x; at; at = parentOf.get(at)) out.add(at);
                return out;
            };
            expect(r.cycle.length).toBeGreaterThanOrEqual(2);
            r.cycle.forEach((x, i) => {
                const from = selfAndAbove(x);
                const to = selfAndAbove(r.cycle[(i + 1) % r.cycle.length]!);
                expect(input.edges.some((e) => from.has(e.from) && to.has(e.to))).toBe(true);
            });
            expect(computeTimelineSchedule(reordered(d, cyclic))).toEqual(r);
        });
    });
});

describe('the compact answer', () => {
    /** Reads the compact form must still say exactly: references outside its own lists, odd keys, dates that are no day. */
    function awkward(d: Draw): TimelineData {
        const { data } = drawRead(d);
        const text = () => d.pick(['', 'x', '"', 'ж-7', 'PL-1', '0', ' ', '\u0000']);
        const rows = data.rows.map((r) => {
            const out = { ...r };
            if (d.chance(0.3)) out.key = d.pick([`${text()}-${d.int(-5, 9)}`, 'PL-007', 'MO-0', 'PL', `PL-${'9'.repeat(16)}`]);
            if (d.chance(0.2)) out.parentId = `outside-${text()}`;
            if (d.chance(0.2)) out.milestoneId = `gone-${text()}`;
            if (d.chance(0.2)) out.calendarId = `cal-${text()}`;
            if (d.chance(0.3)) out.dueDate = d.pick(['2026-02-30', text(), '0001-01-01', '2026-13-01']);
            if (d.chance(0.2)) out.assigneeId = text();
            if (d.chance(0.2)) out.projectId = `elsewhere-${text()}`;
            if (d.chance(0.2)) out.title = text();
            if (d.chance(0.2)) out.version = d.int(-5, 1_000_000);
            return out;
        });
        const edges = data.edges.map((e) => (d.chance(0.2) ? { ...e, [d.pick(['fromId', 'toId'])]: `hidden-${text()}` } : e));
        return { ...data, rows, edges };
    }

    it('decodes to exactly the read it was made from, and the schedule over it is unchanged', () => {
        holds(300, (d) => {
            const { data } = drawRead(d);
            const decoded = overTheWire(data);
            expect(decoded).toStrictEqual(plain(data));
            expect(scheduleTimeline(decoded).schedule).toEqual(computeTimelineSchedule(data));
        });
    });

    it('is exact for awkward reads too', () => {
        holds(300, (d) => {
            const data = awkward(d);
            expect(overTheWire(data)).toStrictEqual(plain(data));
        });
    });

    it("sends each row's id once, a parent and a relation's ends as row positions, and the columns once", () => {
        holds(100, (d) => {
            const { data } = drawRead(d);
            if (data.edges.length === 0 || data.rows.every((r) => r.parentId === null)) return 'skip';
            const wire = encodeTimeline(data);
            expect(wire.columns.rows).toEqual([...TIMELINE_ROW_COLUMNS]);
            const text = JSON.stringify(wire);
            for (const r of data.rows) expect(text.split(`"${r.id}"`).length - 1).toBe(1);
            const at = (name: (typeof TIMELINE_ROW_COLUMNS)[number]) => wire.columns.rows.indexOf(name);
            for (const cells of wire.rows) {
                expect(cells).toHaveLength(TIMELINE_ROW_COLUMNS.length);
                const parent = cells[at('parent')];
                expect(parent === null || typeof parent === 'number').toBe(true);
                expect(typeof cells[at('key')]).toBe('number');
            }
            for (const [, from, to] of wire.edges) expect([typeof from, typeof to]).toEqual(['number', 'number']);
        });
    });

    it('reads its columns by name, and refuses an answer it cannot read rather than guessing', () => {
        const wire = encodeTimeline(drawRead(draw(4_190)).data);
        const order = [...wire.columns.rows.keys()].reverse();
        const turned: TimelineWire = { ...wire, columns: { ...wire.columns, rows: order.map((i) => wire.columns.rows[i]!) }, rows: wire.rows.map((cells) => order.map((i) => cells[i]!)) };
        expect(decodeTimeline(turned)).toStrictEqual(decodeTimeline(wire));
        expect(() => decodeTimeline({ ...wire, format: 'timeline/plain' } as unknown as TimelineWire)).toThrow(/unknown format/);
        expect(() => decodeTimeline({ ...wire, columns: { ...wire.columns, rows: wire.columns.rows.filter((c) => c !== 'due') } })).toThrow(/"due" missing/);
        const at = wire.columns.rows.indexOf('calendar');
        expect(() => decodeTimeline({ ...wire, rows: wire.rows.map((cells) => cells.map((c, i) => (i === at ? 99 : c))) })).toThrow(/out of range/);
    });
});

describe('a write placed in a cached read', () => {
    const read = (): TimelineData => {
        const { data } = drawRead(draw(7));
        const rows = ['w0', 'w1'].map((id) => ({ ...data.rows[0]!, id, stateCategory: 'UNSTARTED' as const, parentId: null, actualStart: null, actualFinish: null }));
        return { ...data, rows, edges: [{ id: 'e', fromId: 'w0', toId: 'w1' }] };
    };
    const change = (r: TimelineRow, over: Partial<TimelineRow>) => ({ ...r, ...over });

    it("takes today as the actual date of an item that starts or finishes, and clears it when it goes back", () => {
        const t = read();
        const started = placeRowInTimeline(t, change(t.rows[0]!, { stateCategory: 'STARTED' }))!;
        expect(started.rows[0]).toMatchObject({ actualStart: t.asOf, actualFinish: null });
        const done = placeRowInTimeline(started, change(started.rows[0]!, { stateCategory: 'DONE' }))!;
        expect(done.rows[0]).toMatchObject({ actualStart: t.asOf, actualFinish: t.asOf });
        expect(placeRowInTimeline(done, change(done.rows[0]!, { stateCategory: 'BACKLOG' }))!.rows[0]).toMatchObject({ actualStart: null, actualFinish: null });
        expect(placeRowInTimeline(t, change(t.rows[0]!, { id: 'unknown' }))).toBeNull();
    });

    it('new dates, a removed row and a removed relation change the read only where they say', () => {
        const t = read();
        const moved = withRowDates(t, [{ id: 'w0', startDate: '2026-04-01', dueDate: null, version: 12 }, { id: 'unknown', startDate: null, dueDate: null }]);
        expect(moved.rows[0]).toMatchObject({ startDate: '2026-04-01', dueDate: null, version: 12 });
        expect(moved.rows[1]).toEqual(t.rows[1]);
        expect(removeRowFromTimeline(t, 'w0')).toMatchObject({ rows: [{ id: 'w1' }], edges: [] });
        expect(removeRowFromTimeline(t, 'unknown')).toBeNull();
        const without = withoutEdge(t, 'e');
        expect(without.edges).toEqual([]);
        expect(withEdge(without, t.edges[0]!).edges).toEqual(t.edges);
        expect(withEdge(t, t.edges[0]!)).toBe(t);
    });
});
