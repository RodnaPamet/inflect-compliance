/**
 * The PM module's forecast (Islestone module A23a; Islestone's
 * `tests/unit/domain/forecast-simulate.test.ts`, same licensor; its owner
 * decisions 318 to 323 and its H3): the derived seed, the refusals (no date
 * ever below a minimum, the sentence's counts named), determinism (byte-equal
 * answers for equal inputs), monotonicity (more remaining never earlier, more
 * completions never later, p50 ≤ p85 ≤ p95, the chance by a due date never
 * falls as it moves later), nearest-rank percentiles against a sorted
 * reference, dates through the calendar, integer hundredths for a share, and
 * the histogram and curve.
 */
import { canonicalJson, fnv1a32, forecastSeed } from '@/app-layer/domain/pm/forecast/seed';
import {
    chanceCurveOf,
    forecastCompletion,
    histogramOf,
    nearestRankPosition,
    trialSeed,
    FORECAST_CAP_WORKING_DAYS,
    FORECAST_DAILY_HISTOGRAM_DAYS,
    FORECAST_PERCENTILES,
    type ForecastInput,
    type ForecastOutcome,
} from '@/app-layer/domain/pm/forecast/simulate';
import { addWorkingDays, compileCalendar, isWorkingDay, toEpochDay, workingDaysInclusive } from '@/app-layer/domain/pm/schedule/calendar';
import { seededRng } from '@/lib/fair-math';

import { holds, type Draw } from '../../../helpers/pm-seeded-random';

const monFri = (holidays: string[] = []) => compileCalendar({ id: 'c', workingWeekdays: [1, 2, 3, 4, 5], holidays: holidays.map((h) => toEpochDay(h)) });
const TODAY = toEpochDay('2026-03-04'); // a Wednesday
const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

function input(over: Partial<ForecastInput> = {}): ForecastInput {
    return { calendar: monFri(), today: TODAY, sample: Array.from({ length: 40 }, (_, i) => [0, 1, 2, 3, 5][i % 5]!), remaining: 30, sharePercent: 100, seed: 7, trials: 2_000, ...over };
}

type Dated = Extract<ForecastOutcome, { refused: null }>;
function dated(o: ForecastOutcome): Dated {
    if (o.refused) throw new Error(`refused: ${o.refused.reason}`);
    return o;
}
const daysOf = (o: Dated) => FORECAST_PERCENTILES.map((p) => o.likely[`p${p}`].day);

/** A history with at least the minimum: 20 working days or more, 20 completions or more; null when the draw has fewer. */
function history(d: Draw): number[] | null {
    const sample = Array.from({ length: d.int(20, 120) }, () => d.int(0, 9));
    return sum(sample) >= 20 ? sample : null;
}
const anySeed = (d: Draw) => d.int(0, 2 ** 32 - 1);

describe('each trial draws from its own mulberry32 stream', () => {
    /** The trial loop written plainly over `seededRng`: what the module's inline stream must equal. */
    function reference(i: ForecastInput): { counts: number[]; beyond: number } {
        const counts = new Array<number>(FORECAST_CAP_WORKING_DAYS + 1).fill(0);
        let beyond = 0;
        for (let t = 0; t < (i.trials ?? 10_000); t += 1) {
            const rng = seededRng(trialSeed(i.seed, t));
            let left = i.remaining * 100;
            let d = 0;
            while (d < FORECAST_CAP_WORKING_DAYS && left > 0) {
                d += 1;
                left -= i.sample[Math.floor(rng() * i.sample.length)]! * i.sharePercent;
            }
            if (left <= 0) counts[d] = counts[d]! + 1;
            else beyond += 1;
        }
        return { counts, beyond };
    }
    it.each([
        ['a whole share', {}],
        ['three quarters of it', { sharePercent: 75, remaining: 41, seed: 99 }],
        ['an uneven history', { sample: [0, 0, 1, 7, 2, 0, 0, 3, 1, 1, 0, 2, 2, 0, 5, 0, 0, 1, 1, 0] }],
    ])('equals the plain loop over it (%s)', (_name, over) => {
        const i = input({ ...over, trials: 1_500 });
        const o = dated(forecastCompletion(i));
        const ref = reference(i);
        const latest = o.distribution.finishing.length;
        expect({ beyond: o.distribution.beyond, finishing: o.distribution.finishing }).toEqual({ beyond: ref.beyond, finishing: ref.counts.slice(1, latest + 1) });
        expect(sum(ref.counts.slice(latest + 1))).toBe(0);
    });
    it('gives trials seeds far apart', () => {
        expect(new Set(Array.from({ length: 10_000 }, (_, t) => trialSeed(7, t))).size).toBe(10_000);
    });
});

describe('the derived seed', () => {
    it('is FNV-1a over canonical JSON, whatever order the keys were written in', () => {
        expect(fnv1a32('')).toBe(0x811c9dc5);
        expect(fnv1a32('a')).toBe(0xe40c292c);
        expect(canonicalJson({ b: 1, a: [2, { d: true, c: 'x' }] })).toBe('{"a":[2,{"c":"x","d":true}],"b":1}');
        const one = forecastSeed({ scope: { projectId: 'p', teamId: 't' }, day: TODAY, sample: [1, 2], remaining: 3, share: 100, trials: 10_000 });
        const two = forecastSeed({ trials: 10_000, share: 100, remaining: 3, sample: [1, 2], day: TODAY, scope: { teamId: 't', projectId: 'p' } });
        expect(one).toBe(two);
    });
    it('changes with every input', () => {
        const base = { scope: 's', day: TODAY, sample: [1, 2, 3], remaining: 5, share: 100, trials: 10_000 };
        const changes = [{}, { scope: 't' }, { day: TODAY + 1 }, { sample: [1, 2, 4] }, { remaining: 6 }, { share: 50 }, { trials: 2_000 }];
        expect(new Set(changes.map((c) => forecastSeed({ ...base, ...c }))).size).toBe(changes.length);
    });
});

describe('refusals first: never a date below the minimums', () => {
    it('refuses nothing remaining, a share of 0, too few completions and too few working days, naming the counts', () => {
        expect(forecastCompletion(input({ remaining: 0 })).refused).toEqual({ reason: 'NOTHING_REMAINING' });
        expect(forecastCompletion(input({ sharePercent: 0 })).refused).toEqual({ reason: 'NO_SHARE' });
        expect(forecastCompletion(input({ sample: Array.from({ length: 22 }, (_, i) => (i < 12 ? 1 : 0)) })).refused).toEqual({ reason: 'TOO_FEW_COMPLETIONS', completions: 12, needed: 20 });
        expect(forecastCompletion(input({ sample: Array.from({ length: 11 }, () => 5) })).refused).toEqual({ reason: 'TOO_FEW_WORKING_DAYS', workingDays: 11, needed: 20 });
    });
    it("refuses a 50th percentile past two years, with the cap's day", () => {
        const o = forecastCompletion(input({ sample: Array.from({ length: 60 }, (_, i) => (i < 20 ? 1 : 0)), remaining: 2_000 }));
        expect(o.refused).toEqual({ reason: 'BEYOND_TWO_YEARS', completions: 20, capDay: addWorkingDays(monFri(), TODAY + 1, FORECAST_CAP_WORKING_DAYS - 1) });
    });
    it('cautions under 50 completions and not from 50', () => {
        expect(dated(forecastCompletion(input({ sample: Array.from({ length: 49 }, () => 1) }))).cautions).toEqual(['FEW_COMPLETIONS']);
        expect(dated(forecastCompletion(input({ sample: Array.from({ length: 50 }, () => 1) }))).cautions).toEqual([]);
    });
    it('refuses input it cannot count in whole items', () => {
        const wrong: Partial<ForecastInput>[] = [{ remaining: 1.5 }, { remaining: -1 }, { sharePercent: 101 }, { sharePercent: 33.3 }, { trials: 0 }, { sample: [1, 0.5] }];
        const accepted = wrong.filter((over) => {
            try {
                forecastCompletion(input(over));
                return true;
            } catch (err) {
                return !(err instanceof RangeError);
            }
        });
        expect(accepted).toEqual([]);
    });
    it('never returns a date for a history below either minimum (property)', () => {
        holds(200, (d) => {
            const sample = d.chance(0.5) ? Array.from({ length: d.int(0, 19) }, () => d.int(0, 30)) : Array.from({ length: d.int(20, 200) }, () => (d.chance(0.05) ? 1 : 0));
            if (sample.length >= 20 && sum(sample) >= 20) return 'skip';
            const o = forecastCompletion(input({ sample, remaining: d.int(1, 500), seed: anySeed(d), trials: 200 }));
            if (!o.refused || 'likely' in o) return false;
            return o.refused.reason === 'TOO_FEW_COMPLETIONS' ? o.refused.completions === sum(sample) : o.refused.reason === 'TOO_FEW_WORKING_DAYS' && o.refused.workingDays === sample.length && o.refused.needed === 20;
        });
    });
});

describe('determinism: same seed, same forecast', () => {
    it('gives byte-equal answers for equal inputs', () => {
        holds(100, (d) => {
            const sample = history(d);
            if (!sample) return 'skip';
            const over = { remaining: d.int(1, 300), seed: anySeed(d), trials: 300 };
            return JSON.stringify(forecastCompletion(input({ sample, ...over }))) === JSON.stringify(forecastCompletion(input({ sample: [...sample], ...over })));
        });
    });
    it('keeps every percentile within the sampling error for another seed', () => {
        const a = daysOf(dated(forecastCompletion(input({ seed: 1, trials: 10_000 }))));
        const b = daysOf(dated(forecastCompletion(input({ seed: 2, trials: 10_000 }))));
        // 10,000 trials put a percentile within a working day or two of another draw's (the spread here is about two weeks).
        const apart = a.map((day, i) => workingDaysInclusive(monFri(), Math.min(day, b[i]!), Math.max(day, b[i]!)) - 1);
        expect(apart.filter((n) => n > 2)).toEqual([]);
    });
});

describe('monotonicity', () => {
    it('p50 ≤ p85 ≤ p95, and every date a working day after today', () => {
        holds(100, (d) => {
            const sample = history(d);
            const o = sample && forecastCompletion(input({ sample, remaining: d.int(1, 400), seed: anySeed(d), trials: 300 }));
            if (!o || o.refused) return 'skip';
            const [p50, p85, p95] = daysOf(o);
            return p50! <= p85! && p85! <= p95! && daysOf(o).every((day) => day > TODAY && isWorkingDay(monFri(), day));
        });
    });
    it('more remaining items never give an earlier date, with one seed', () => {
        holds(100, (d) => {
            const sample = history(d);
            if (!sample) return 'skip';
            const remaining = d.int(1, 200);
            const seed = anySeed(d);
            const a = forecastCompletion(input({ sample, remaining, seed, trials: 300 }));
            const b = forecastCompletion(input({ sample, remaining: remaining + d.int(1, 100), seed, trials: 300 }));
            if (a.refused || b.refused) return 'skip';
            const later = daysOf(b);
            return daysOf(a).every((day, i) => later[i]! >= day);
        });
    });
    it('a larger count on every sampled day never gives a later date, with one seed', () => {
        holds(100, (d) => {
            const sample = history(d);
            if (!sample) return 'skip';
            const plus = d.int(1, 5);
            const over = { remaining: d.int(1, 300), seed: anySeed(d), trials: 300 };
            const a = forecastCompletion(input({ sample, ...over }));
            if (a.refused) return 'skip';
            const faster = daysOf(dated(forecastCompletion(input({ sample: sample.map((c) => c + plus), ...over }))));
            return daysOf(a).every((day, i) => faster[i]! <= day);
        });
    });
    it('the chance by a due date never falls as the due date moves later, and one of today or earlier has passed', () => {
        const chance = (due: number) => dated(forecastCompletion(input({ dueDate: due, trials: 3_000 }))).due!;
        expect([TODAY - 2, TODAY].map(chance)).toEqual([
            { day: TODAY - 2, finished: null, passed: true },
            { day: TODAY, finished: null, passed: true },
        ]);
        const finished = Array.from({ length: 77 }, (_, i) => chance(TODAY + 1 + i).finished!);
        expect(finished).toEqual([...finished].sort((a, b) => a - b));
        expect(finished.at(-1)).toBe(3_000);
    });
});

describe('percentiles, dates and the distribution', () => {
    it('read the nearest rank of the outcomes, as a sort would', () => {
        expect([nearestRankPosition(50, 10_000), nearestRankPosition(85, 20), nearestRankPosition(95, 1)]).toEqual([5_000, 17, 1]);
        holds(100, (d) => {
            const sample = history(d);
            const o = sample && forecastCompletion(input({ sample, remaining: d.int(1, 200), seed: anySeed(d), trials: 301 }));
            if (!o || o.refused) return 'skip';
            const { days, finishing, beyond } = o.distribution;
            const outcomes = [...finishing.flatMap((c, i) => new Array<number>(c).fill(days[i]!)), ...new Array<number>(beyond).fill(Infinity)];
            if (outcomes.length !== 301) return false;
            return FORECAST_PERCENTILES.every((p) => {
                const likely = o.likely[`p${p}`];
                return outcomes[Math.ceil((p * 301) / 100) - 1] === (likely.beyond ? Infinity : likely.day);
            });
        });
    });
    it('turn working day d into the d-th working day after today, holidays ahead skipped', () => {
        const cal = monFri(['2026-03-06', '2026-03-09']);
        const { days } = dated(forecastCompletion(input({ calendar: cal, trials: 500 }))).distribution;
        expect(days).toEqual(days.map((_, i) => addWorkingDays(cal, TODAY + 1, i)));
        expect(days[1]).toBe(toEpochDay('2026-03-10')); // Thu 5th, then past Fri 6th, the weekend and Mon 9th
    });
    it('count a share in whole hundredths of an item: half of three is one and a half', () => {
        // Every day finishes 3; at 50 % that is 150 hundredths a day, so 3 items take 2 days and 4 take 3.
        const flat = Array.from({ length: 20 }, () => 3);
        expect(dated(forecastCompletion(input({ sample: flat, remaining: 3, sharePercent: 50 }))).likely.p95.day).toBe(addWorkingDays(monFri(), TODAY + 1, 1));
        expect(dated(forecastCompletion(input({ sample: flat, remaining: 4, sharePercent: 50 }))).likely.p50.day).toBe(addWorkingDays(monFri(), TODAY + 1, 2));
    });
    it("shows a percentile past the cap as later than the cap's day", () => {
        // One day in 200 finishes 20: two such days in 520 are likely (the 50th within the cap), three are not.
        const o = dated(forecastCompletion(input({ sample: Array.from({ length: 200 }, (_, i) => (i === 0 ? 20 : 0)), remaining: 40 })));
        expect(o.likely.p95).toEqual({ day: o.distribution.capDay, beyond: true });
        expect(o.distribution.beyond).toBeGreaterThan(0);
    });
    it('draws a histogram per working day, by ISO week past 92 days, and a curve that ends at the finished trials', () => {
        const o = dated(forecastCompletion(input()));
        const daily = histogramOf(o.distribution);
        expect(daily.resolution).toBe('day');
        expect(sum(daily.buckets.map((b) => b.trials))).toBe(2_000 - o.distribution.beyond);
        const curve = chanceCurveOf(o.distribution).map((c) => c.finished);
        expect(curve.at(-1)).toBe(2_000 - o.distribution.beyond);
        expect(curve).toEqual([...curve].sort((a, b) => a - b));

        const slow = dated(forecastCompletion(input({ sample: Array.from({ length: 40 }, (_, i) => (i % 2 === 0 ? 1 : 0)), remaining: 60 })));
        const weekly = histogramOf(slow.distribution);
        expect(weekly.resolution).toBe('week');
        const first = slow.distribution.days[slow.distribution.finishing.findIndex((c) => c > 0)]!;
        expect(slow.distribution.days.at(-1)! - first).toBeGreaterThan(FORECAST_DAILY_HISTOGRAM_DAYS);
        expect(sum(weekly.buckets.map((b) => b.trials))).toBe(2_000 - slow.distribution.beyond);
        expect(weekly.buckets.filter((b) => b.end - b.start >= 7)).toEqual([]);
    });
});
