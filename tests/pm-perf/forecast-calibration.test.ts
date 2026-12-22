/**
 * The forecast's calibration on the seeded database (Islestone module A23a;
 * Islestone's `tests/perf/forecast-calibration.test.ts` and its
 * `usecases/forecast-calibration.ts`, same licensor; its owner decisions 325
 * and 553): every project's completions replayed from every weekly origin,
 * the history as it stood then, for the next 10, 25 and 50 completions, and
 * scored against the record as it stands now. The 85 % date must hold 80 to
 * 90 % of the time, pooled over the three sizes, over at least 200 scorable
 * origins; the band is never widened to pass. The seed's record is synthetic
 * and non-stationary on purpose (`scripts/pm-seed-scale/history.ts`), so the
 * back-test is not calibrated by construction.
 *
 * The band is held on the 10k seed only: the 100k seed's projects finish many
 * times as many items a day, so the next 10 to 50 completions fall within a
 * day or two and the percentiles' dates tie with the actual day, which a
 * day-level back-test counts as held. There the test prints the rate and
 * holds the back-test's size and the percentiles' order alone.
 */
import { daySpansOfItems } from '@/app-layer/domain/pm/analytics/completion';
import { epochDayOf, startOfEpochDay } from '@/app-layer/domain/pm/analytics/zone';
import { backtest, BACKTEST_SIZES } from '@/app-layer/domain/pm/forecast/backtest';
import { DEFAULT_FORECAST_HISTORY_WEEKS } from '@/app-layer/domain/pm/forecast/sample';
import { FORECAST_PERCENTILES, FORECAST_TRIALS } from '@/app-layer/domain/pm/forecast/simulate';
import { todayIn } from '@/app-layer/domain/pm/schedule/calendar';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { WorkItemTransitionRepository } from '@/app-layer/repositories/pm/WorkItemTransitionRepository';
import type { RequestContext } from '@/app-layer/types';
import { resolveWorkingCalendars } from '@/app-layer/usecases/pm/working-calendar';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { prisma } from '@/lib/prisma';

import { shapeOf } from '../../scripts/pm-seed-scale/shapes';

import { seededOwner } from './seeded-owner';

jest.setTimeout(600_000);

const shape = shapeOf(process.env.PM_PERF_SHAPE ?? '10k');

type Score = { scorable: number; held: number };
const rate = (s: Score) => s.held / s.scorable;

/** Back-test every visible project's forecasts: per size, the scores of the 50, 85 and 95 % dates. */
async function backtestWorkspace(ctx: RequestContext): Promise<{ projects: number; bySize: Array<{ size: number; scores: Score[] }> }> {
    const now = new Date();
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const projects = await ProjectRepository.list(db, ctx, v, { includeArchived: true });
        const calendars = await resolveWorkingCalendars(db, ctx);
        const bySize = BACKTEST_SIZES.map((size) => ({ size: size as number, scores: FORECAST_PERCENTILES.map((): Score => ({ scorable: 0, held: 0 })) }));
        for (const project of projects) {
            const { timeZone: tz, compiled } = calendars.forTeam(project.teamId);
            const firstAt = await WorkItemTransitionRepository.firstRecordedAt(db, ctx, { visibility: v, projectIds: [project.id], teamId: null });
            if (!firstAt) continue;
            const firstRecordedDay = epochDayOf(firstAt, tz);
            const scope = { visibility: v, projectIds: [project.id], teamIds: null, cycle: null, milestone: null, itemIds: null };
            const rows = await WorkItemTransitionRepository.completionSpanRows(db, ctx, scope, { from: startOfEpochDay(firstRecordedDay, tz), asOf: now }, 50_000);
            const results = backtest({
                calendar: compiled,
                spans: daySpansOfItems(rows, (at) => epochDayOf(at, tz)),
                firstRecordedDay,
                today: todayIn(tz, now),
                weeks: DEFAULT_FORECAST_HISTORY_WEEKS,
                sizes: BACKTEST_SIZES,
                trials: FORECAST_TRIALS,
                scopeKey: { calibration: project.id },
            });
            results.forEach((r, i) =>
                FORECAST_PERCENTILES.forEach((p, k) => {
                    const total = bySize[i]!.scores[k]!;
                    total.scorable += r.scores[`p${p}`].scorable;
                    total.held += r.scores[`p${p}`].held;
                }),
            );
        }
        return { projects: projects.length, bySize };
    });
}

afterAll(async () => {
    await prisma.$disconnect();
});

describe(`the PM forecast's calibration (${shape.name})`, () => {
    it('holds the 85 % date 80 to 90 % of the time on the 10k seed, over at least 200 scorable origins', async () => {
        const { ctx } = await seededOwner(shape);
        const { projects, bySize } = await backtestWorkspace(ctx);
        const pooled = bySize.reduce((t, { scores }) => ({ scorable: t.scorable + scores[1]!.scorable, held: t.held + scores[1]!.held }), { scorable: 0, held: 0 });
        const line = ({ size, scores }: (typeof bySize)[number]) => `next ${size}: ${scores.map((s, k) => `${FORECAST_PERCENTILES[k]} % ${s.held}/${s.scorable}`).join(', ')}`;
        process.stdout.write(`forecast calibration, ${projects} projects: ${bySize.map(line).join('; ')}; pooled 85 % ${(100 * rate(pooled)).toFixed(1)} %\n`);
        expect(projects).toBeGreaterThan(0);
        expect(pooled.scorable).toBeGreaterThanOrEqual(200);
        const outsideTheBand = shape.name === '10k' && (rate(pooled) < 0.8 || rate(pooled) > 0.9);
        expect(outsideTheBand ? pooled : null).toBeNull();
        // The percentiles are ordered: a later date holds at least as often.
        expect(bySize.filter(({ scores: [p50, p85, p95] }) => rate(p50!) > rate(p85!) || rate(p85!) > rate(p95!))).toEqual([]);
    });
});
