/**
 * The module's weekly numbers (Islestone module 9.1): how much it was used in the last
 * whole week, over every workspace of the deployment that holds it. Run by the Platform's
 * job `module-weekly-numbers`, which hands over the workspaces.
 *
 *   - **Items** created and finished, as the throughput counts them: what an import
 *     brought was neither created nor finished here, and a finished item opened again
 *     since does not count.
 *   - **People** who changed something in the module. A person of two workspaces is one.
 *   - **Proposals** of agents that people approved and refused.
 *   - **How far forecasts were off.** The product forecasts "the next ten finished items"
 *     again from each Monday of the last year, for each team, from what the record held
 *     then (`domain/pm/forecast/backtest.ts`, the same replay a forecast shows as its own
 *     record). Of those, the ones whose tenth item was finished in the week are compared
 *     with the day that was as likely as not. Nothing a person asked is read or kept.
 *
 * What comes out is a handful of numbers for the whole deployment, set on the Platform's
 * metrics and written in one log line. No workspace, team, project or person is named by
 * either, nothing is stored, and nothing is sent anywhere: the ids of people are held only
 * while they are counted.
 */
import { epochDayOf, startOfEpochDay } from '@/app-layer/domain/pm/analytics/zone';
import { daySpansOfItems } from '@/app-layer/domain/pm/analytics/completion';
import { backtest, BACKTEST_SIZES, RECORD_COMPLETION_LIMIT, RECORD_TRIALS, RECORD_WEEKS } from '@/app-layer/domain/pm/forecast/backtest';
import { DEFAULT_FORECAST_HISTORY_WEEKS } from '@/app-layer/domain/pm/forecast/sample';
import { forecastMisses, lastWholeWeek, medianOf, type CountedWeek } from '@/app-layer/domain/pm/weekly-numbers';
import { fromEpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { WeeklyNumbersRepository } from '@/app-layer/repositories/pm/WeeklyNumbersRepository';
import { WorkItemTransitionRepository, type RecordScope } from '@/app-layer/repositories/pm/WorkItemTransitionRepository';
import type { RequestContext } from '@/app-layer/types';
import { countAnsweredModuleProposals } from '@/app-layer/usecases/module-agent-proposals';
import { setPmWeeklyNumbers, type PmWeeklyNumbers } from '@/lib/observability/business-metrics';
import { logger } from '@/lib/observability/logger';
import { runInPmReadContext } from '@/lib/pm/db-context';

import { resolveWorkingCalendars, type ResolvedCalendar } from './working-calendar';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The size of the forecasts replayed: the next ten finished items, the smallest the calibration uses, so that a small team has one. */
const FORECAST_SIZE = BACKTEST_SIZES[0];

/** The most teams of one workspace whose forecasts are replayed. */
const TEAMS_MAX = 200;

/** One workspace's week. `people` are ids, held until the workspaces are added up. */
export interface WorkspaceWeek {
    created: number;
    done: number;
    people: string[];
    approved: number;
    refused: number;
    /** Per forecast that came due in the week, how many days it was off. */
    misses: number[];
}

const wholeWorkspace = (visibility: RecordScope['visibility'], teamIds: readonly string[] | null = null): RecordScope => ({ visibility, projectIds: null, teamIds, cycle: null, milestone: null, itemIds: null });

/** How far off one team's forecasts were that came due in the week. Read in one transaction, reckoned outside it. */
async function missesOfTeam(ctx: RequestContext, teamId: string, calendar: ResolvedCalendar, week: CountedWeek, now: Date): Promise<number[]> {
    const tz = calendar.timeZone;
    const today = week.sunday + 1;
    const weeks = DEFAULT_FORECAST_HISTORY_WEEKS;
    const originsFrom = today - 7 * RECORD_WEEKS;
    const record = await runInPmReadContext(ctx, async (db) => {
        const visibility = await visibleProjects(ctx, db);
        const firstAt = await WorkItemTransitionRepository.firstRecordedAt(db, ctx, { visibility, projectIds: null, teamId });
        if (!firstAt) return null;
        const from = startOfEpochDay(originsFrom - 7 * weeks, tz);
        return { firstAt, rows: await WorkItemTransitionRepository.completionSpanRows(db, ctx, wholeWorkspace(visibility, [teamId]), { from, asOf: now }, RECORD_COMPLETION_LIMIT + 1) };
    });
    // Past the bound the product shows no record of its forecasts either.
    if (!record || new Set(record.rows.map((r) => r.workItemId)).size > RECORD_COMPLETION_LIMIT) return [];
    const [result] = backtest({
        calendar: calendar.compiled,
        spans: daySpansOfItems(record.rows, (at) => epochDayOf(at, tz)),
        firstRecordedDay: epochDayOf(record.firstAt, tz),
        today,
        weeks,
        sizes: [FORECAST_SIZE],
        trials: RECORD_TRIALS,
        scopeKey: teamId,
        originsFrom,
    });
    return forecastMisses(result!.trace, week);
}

/** One workspace's last whole week, as its system user. */
export async function countWorkspaceWeek(ctx: RequestContext, now: Date = new Date()): Promise<WorkspaceWeek> {
    const week = lastWholeWeek(now);
    const { teams, calendars, ...counts } = await runInPmReadContext(ctx, async (db) => {
        const scope = wholeWorkspace(await visibleProjects(ctx, db));
        const items = await WorkItemTransitionRepository.windowCounts(db, ctx, scope, { from: week.from, to: week.to, asOf: now });
        const people = await WeeklyNumbersRepository.activePeople(db, ctx, week);
        const proposals = await countAnsweredModuleProposals(db, ctx, 'PM', week);
        // The teams that finished something: one with nothing finished has no forecast that came
        // due. A day wider on each side, because a team's own Monday to Sunday is not UTC's.
        const around = { from: new Date(week.from.getTime() - DAY_MS), to: new Date(week.to.getTime() + DAY_MS), asOf: now };
        const finished = await WorkItemTransitionRepository.completionDurations(db, ctx, scope, around, RECORD_COMPLETION_LIMIT);
        const finishers = [...new Set(finished.map((row) => row.teamId))].sort().slice(0, TEAMS_MAX);
        return { ...items, people, ...proposals, teams: finishers, calendars: await resolveWorkingCalendars(db, ctx, finishers) };
    });
    const misses: number[] = [];
    for (const teamId of teams) misses.push(...(await missesOfTeam(ctx, teamId, calendars.forTeam(teamId), week, now)));
    return { ...counts, misses };
}

export interface WeeklyNumbersOutcome {
    /** The Monday of the week counted (YYYY-MM-DD). */
    week: string;
    workspaces: number;
    /** Workspaces whose count failed: they are missing from the numbers. */
    failed: number;
    /** Null when no workspace was counted: nothing is set on the metrics then. */
    numbers: PmWeeklyNumbers | null;
}

/**
 * Count the last whole week over these workspaces and set the numbers on the Platform's
 * metrics. One workspace that cannot be read is logged, counted in `failed` and left out,
 * so that it does not take the whole deployment's week with it; when none can be read the
 * run fails and the queue tries again. A second run of the same week sets the same numbers.
 */
export async function countModuleWeek(input: { tenantIds: readonly string[]; now?: Date }): Promise<WeeklyNumbersOutcome> {
    const now = input.now ?? new Date();
    const week = fromEpochDay(lastWholeWeek(now).monday);
    const people = new Set<string>();
    const misses: number[] = [];
    const sum = { created: 0, done: 0, approved: 0, refused: 0 };
    let failed = 0;
    let lastError: unknown;
    for (const tenantId of input.tenantIds) {
        try {
            const w = await countWorkspaceWeek(await buildTenantSystemJobContext({ tenantId, job: 'module-weekly-numbers' }), now);
            for (const id of w.people) people.add(id);
            misses.push(...w.misses);
            for (const key of ['created', 'done', 'approved', 'refused'] as const) sum[key] += w[key];
        } catch (err) {
            failed += 1;
            lastError = err;
            logger.warn('the weekly numbers of one workspace could not be counted', { component: 'pm-weekly-numbers', tenantId, err: err instanceof Error ? err : new Error(String(err)) });
        }
    }
    const workspaces = input.tenantIds.length - failed;
    if (workspaces === 0) {
        if (failed > 0) throw lastError;
        return { week, workspaces, failed, numbers: null };
    }
    const numbers: PmWeeklyNumbers = {
        itemsCreated: sum.created,
        itemsDone: sum.done,
        activePeople: people.size,
        proposalsApproved: sum.approved,
        proposalsRefused: sum.refused,
        forecasts: misses.length,
        forecastsOffDays: medianOf(misses),
    };
    setPmWeeklyNumbers(numbers, now);
    logger.info('the weekly numbers of the PM module', { component: 'pm-weekly-numbers', week, workspaces, failed, ...numbers });
    return { week, workspaces, failed, numbers };
}
