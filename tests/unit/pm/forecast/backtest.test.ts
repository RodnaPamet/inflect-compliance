/**
 * The forecast's history and back-test (Islestone module A23a; Islestone's
 * `tests/unit/domain/forecast-backtest.test.ts`, same licensor; its owner
 * decisions 318 and 325): the window (ending yesterday, never before the first
 * record), the daily sample (non-working days folded forward, or back at the
 * window's end, nothing lost), completion spans against completion as of a
 * moment, the back-test never reading a row after its origin (a later reopen
 * changes no origin's forecast), its scoring and its calibration on a
 * stationary history.
 */
import type { WorkflowStateCategory } from '@prisma/client';

import { completionAsOf, completionSpans, daySpansOf, daySpansOfItems, type SpanRow } from '@/app-layer/domain/pm/analytics/completion';
import type { RecordFact } from '@/app-layer/domain/pm/analytics/record';
import { backtest, recordSize, seriesAsOfStartOf, weeklyOrigins, wilsonBand, type DaySpan } from '@/app-layer/domain/pm/forecast/backtest';
import { dailySample, historyWindow } from '@/app-layer/domain/pm/forecast/sample';
import { compileCalendar, isoWeekday, isWorkingDay, toEpochDay } from '@/app-layer/domain/pm/schedule/calendar';

import { holds, mulberry32 } from '../../../helpers/pm-seeded-random';

const monFri = (holidays: string[] = []) => compileCalendar({ id: 'c', workingWeekdays: [1, 2, 3, 4, 5], holidays: holidays.map((h) => toEpochDay(h)) });
const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

describe('the history window', () => {
    const today = toEpochDay('2026-03-04');
    it('ends yesterday and runs back the chosen weeks', () => {
        expect(historyWindow(today, 12, toEpochDay('2025-01-01'))).toEqual({ from: today - 84, to: today - 1 });
    });
    it('never starts before the first recorded day, and is nothing without a record before today', () => {
        expect(historyWindow(today, 12, today - 10)).toEqual({ from: today - 10, to: today - 1 });
        expect(historyWindow(today, 12, today)).toBeNull();
        expect(historyWindow(today, 12, null)).toBeNull();
    });
});

describe('the daily sample', () => {
    const cal = monFri(['2026-03-03']);
    const from = toEpochDay('2026-02-27'); // a Friday
    const to = toEpochDay('2026-03-08'); // a Sunday
    it("has one count per working day, a weekend's completions on the next working day and the window's last weekend on its last working day", () => {
        const per = new Map([
            [toEpochDay('2026-02-28'), 2], // Saturday → Monday 2 March
            [toEpochDay('2026-03-03'), 1], // a holiday → Wednesday 4 March
            [toEpochDay('2026-03-07'), 4], // Saturday, nothing after in the window → Friday 6 March
            [toEpochDay('2026-03-09'), 9], // outside the window
        ]);
        expect(dailySample(per, cal, from, to)).toEqual({
            days: ['2026-02-27', '2026-03-02', '2026-03-04', '2026-03-05', '2026-03-06'].map(toEpochDay),
            counts: [0, 2, 1, 0, 4],
            completions: 7,
        });
    });
    it('loses no completion inside a window with a working day (property)', () => {
        holds(200, (d) => {
            const per = new Map<number, number>();
            for (let k = d.int(0, 60); k > 0; k -= 1) {
                const day = from + d.int(0, 40);
                per.set(day, (per.get(day) ?? 0) + d.int(1, 5));
            }
            const end = from + 30;
            const s = dailySample(per, cal, from, end);
            const inWindow = sum([...per].filter(([day]) => day <= end).map(([, c]) => c));
            return s.completions === inWindow && sum(s.counts) === inWindow && s.days.every((day) => isWorkingDay(cal, day));
        });
    });
});

// ─── Completion spans ────────────────────────────────────────────────────

const CATEGORIES: readonly WorkflowStateCategory[] = ['BACKLOG', 'UNSTARTED', 'STARTED', 'DONE', 'CANCELLED'];

describe('completion spans equal completion as of a moment', () => {
    it('agree at every reading moment on random histories (reopens, deletions, restores, ties)', () => {
        holds(300, (d) => {
            let t = 1_000;
            const facts: RecordFact[] = Array.from({ length: d.int(1, 12) }, (_, i) => {
                t += d.int(0, 3) * 1000;
                return { workItemId: 'w', projectId: d.chance(0.5) ? 'in' : 'out', teamId: 't', cycleId: null, stateCategory: d.pick(CATEGORIES), deleted: d.chance(0.3), at: new Date(t), seq: i + 1 };
            });
            const spans = completionSpans(
                facts.map((f, i): SpanRow => ({ at: f.at, seq: f.seq, stateCategory: f.stateCategory, fromStateCategory: i === 0 ? null : facts[i - 1]!.stateCategory, deleted: f.deleted, inScope: f.projectId === 'in' })),
            );
            const moments = Array.from({ length: t / 500 + 5 }, (_, i) => i * 500);
            return moments.every((r) => {
                const c = completionAsOf(facts, r);
                const expected = c && c.row.projectId === 'in' ? c.row.at.getTime() : null;
                const holding = spans.filter((s) => s.from.getTime() <= r && (s.to === null || s.to.getTime() > r));
                return holding.length <= 1 && (holding[0]?.completedAt.getTime() ?? null) === expected;
            });
        });
    });

    const DAY = 86_400_000;
    const dayOf = (at: Date) => Math.floor(at.getTime() / DAY);
    it('count from the day after the row to the day of the closing row, midnight belonging to the day it begins', () => {
        const spans = daySpansOf(
            [
                { completedAt: new Date(10 * DAY + 5), from: new Date(10 * DAY + 5), to: new Date(12 * DAY) },
                { completedAt: new Date(20 * DAY), from: new Date(20 * DAY), to: null },
                { completedAt: new Date(30 * DAY + 1), from: new Date(30 * DAY + 1), to: new Date(30 * DAY + 9) }, // reopened the same day: never seen at a day's start
            ],
            dayOf,
        );
        expect(spans).toEqual([
            { day: 10, seenFrom: 11, seenUntil: 12 },
            { day: 20, seenFrom: 21, seenUntil: null },
        ]);
    });
    it("take each item's rows by themselves", () => {
        const done = (workItemId: string, day: number) => ({ workItemId, at: new Date(day * DAY + 1), seq: day, stateCategory: 'DONE' as const, fromStateCategory: 'STARTED' as const, deleted: false, inScope: true });
        const reopened = { ...done('a', 3), stateCategory: 'STARTED' as const, fromStateCategory: 'DONE' as const };
        expect(daySpansOfItems([done('a', 1), reopened, done('b', 2)], dayOf)).toEqual([
            { day: 1, seenFrom: 2, seenUntil: 3 },
            { day: 2, seenFrom: 3, seenUntil: null },
        ]);
        expect(daySpansOfItems([], dayOf)).toEqual([]);
    });
});

// ─── The back-test ───────────────────────────────────────────────────────

/** A stationary history: each working day draws a count from `pool`, every completion still counting. */
function stationary(cal: ReturnType<typeof monFri>, from: number, to: number, pool: number[], seed: number): DaySpan[] {
    const rng = mulberry32(seed);
    const out: DaySpan[] = [];
    for (let d = from; d <= to; d += 1) {
        if (!isWorkingDay(cal, d)) continue;
        const c = pool[Math.floor(rng() * pool.length)]!;
        for (let k = 0; k < c; k += 1) out.push({ day: d, seenFrom: d + 1, seenUntil: null });
    }
    return out;
}

describe('the back-test', () => {
    const cal = monFri();
    const first = toEpochDay('2025-01-06');
    const today = toEpochDay('2026-01-05');

    it('places origins on the first working day of each ISO week', () => {
        expect(weeklyOrigins(monFri(['2026-01-05']), toEpochDay('2025-12-29'), toEpochDay('2026-01-19'))).toEqual(['2025-12-29', '2026-01-06', '2026-01-12', '2026-01-19'].map(toEpochDay));
        expect(weeklyOrigins(cal, first, today).filter((d) => isoWeekday(d) !== 1)).toEqual([]);
    });

    it('reads the series as it stood when the origin began', () => {
        const spans: DaySpan[] = [
            { day: 10, seenFrom: 11, seenUntil: 14 }, // reopened on day 14
            { day: 12, seenFrom: 13, seenUntil: null },
        ];
        expect([12, 14, 15].map((origin) => [...seriesAsOfStartOf(spans, origin)])).toEqual([[[10, 1]], [[10, 1], [12, 1]], [[12, 1]]]);
    });

    it("never sees a row after its origin: a later reopen changes no earlier origin's forecast", () => {
        const spans = stationary(cal, first, today, [0, 1, 2, 3, 4, 6], 3);
        const late = toEpochDay('2025-10-01');
        const base = { calendar: cal, firstRecordedDay: first, today, weeks: 12, sizes: [25], trials: 1_000, scopeKey: 's' };
        // Reopen (end the counting of) every completion of the summer, from 1 October on.
        const reopened = spans.map((s) => (s.day < late && s.day > late - 60 ? { ...s, seenUntil: late } : s));
        const traceOf = (of: DaySpan[]) => backtest({ ...base, spans: of })[0]!.trace;
        const [before, after] = [traceOf(spans), traceOf(reopened)];
        // Every origin up to 1 October forecasts as it did; only the actuals, read as the record stands now, move.
        const upTo = (trace: typeof before) => trace.filter((x) => x.origin <= late).map((x) => [x.origin, x.likely]);
        expect(upTo(before).length).toBeGreaterThan(20);
        expect(upTo(after)).toEqual(upTo(before));
        const past = (trace: typeof before) => trace.filter((x) => x.origin > late).map((x) => x.likely);
        expect(past(after)).not.toEqual(past(before));
    });

    it('scores a stationary history close to its percentiles (calibrated by construction)', () => {
        const spans = stationary(cal, first, today, [0, 1, 1, 2, 3, 3, 4, 5, 8], 11);
        const [r] = backtest({ calendar: cal, spans, firstRecordedDay: first, today, weeks: 12, sizes: [25], trials: 2_000, scopeKey: 'stationary' });
        const { p50, p85, p95 } = r!.scores;
        expect(r!.refused).toBe(0);
        expect(p85.scorable).toBeGreaterThanOrEqual(30);
        expect(p85.held / p85.scorable).toBeGreaterThan(0.65);
        expect([p50.held, p85.held, p95.held]).toEqual([p50.held, p85.held, p95.held].sort((a, b) => a - b));
    });

    it('over many histories an 85 % date holds about 85 % of the time (the H3 gate)', () => {
        // One history's origins overlap, so one alone may hold 70 % or 100 %; what is held to its percentile is the share over forty.
        const pools = [[0, 1, 1, 2, 3, 3, 4, 5, 8], [0, 0, 1, 1, 2], [2, 3, 3, 4], [0, 0, 0, 2, 9]];
        const totals = { p50: [0, 0], p85: [0, 0], p95: [0, 0] } as Record<'p50' | 'p85' | 'p95', [number, number]>;
        for (let seed = 1; seed <= 40; seed += 1) {
            const spans = stationary(cal, first, today, pools[seed % pools.length]!, seed);
            const [r] = backtest({ calendar: cal, spans, firstRecordedDay: first, today, weeks: 12, sizes: [25], trials: 500, scopeKey: `s${seed}` });
            for (const p of ['p50', 'p85', 'p95'] as const) {
                totals[p][0] += r!.scores[p].held;
                totals[p][1] += r!.scores[p].scorable;
            }
        }
        const share = (p: 'p50' | 'p85' | 'p95') => Math.round((100 * totals[p][0]) / totals[p][1]);
        expect(totals.p85[1]).toBeGreaterThan(1_000);
        // Measured 60, 88 and 95. A date is a whole day and one met on it holds, so each lies a little above its percentile.
        expect([share('p50') >= 50 && share('p50') <= 66, share('p85') >= 82 && share('p85') <= 91, share('p95') >= 92 && share('p95') <= 98]).toEqual([true, true, true]);
    });

    it('counts a passed date with no actual as a miss and leaves an unknown one out', () => {
        // Working days of one a day, then nothing: a forecast of the next 10 from the last origins never resolves.
        const spans = stationary(cal, first, first + 119, [1], 1);
        const [r] = backtest({ calendar: cal, spans, firstRecordedDay: first, today: first + 200, weeks: 4, sizes: [10], trials: 500, scopeKey: 'k' });
        expect(r!.scores.p95.scorable).toBeGreaterThan(r!.scores.p95.held);
    });

    it("gives a Wilson band and the record's size", () => {
        expect(wilsonBand(0, 0)).toBeNull();
        const [lo, hi] = wilsonBand(85, 100)!;
        expect(lo).toBeCloseTo(0.767, 2);
        expect(hi).toBeCloseTo(0.907, 2);
        expect([recordSize(30, 100), recordSize(30, 25), recordSize(7, 75)]).toEqual([30, 120, 10]);
    });
});
