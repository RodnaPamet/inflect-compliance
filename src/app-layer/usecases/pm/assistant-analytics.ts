/**
 * The module's analytics as the in-product assistant reads them for a person
 * (Islestone module 6.4e; Islestone's owner decision 332).
 *
 * Nothing is calculated here a second time. Each answer is one of the pages'
 * own reads (`analytics.ts`, `analytics-forecast.ts`, `cycle.ts`), under the
 * same key and the same project visibility, written out so that a model cannot
 * misread it: every number says what it counts, its unit and its period, and
 * where a page says that there is nothing to measure, so does the answer, in
 * the page's words.
 *
 *   - **No person.** Decision 332 allows a person's assistant the module's
 *     analytics, and never the time people keep others waiting, nor a ranking
 *     of people. So `analytics-waiting.ts` is not read here, and no filter
 *     names a person (`ASSISTANT_SCOPE_FILTERS`): the same question asked once
 *     per assignee would be that ranking. A filter by words is left out for
 *     the same reason, since a person's name is one.
 *   - **Named scope.** An id nobody sees matches nothing, and nought is then an
 *     answer that looks true. So each id is read as the record it is, under the
 *     person's own visibility, and one that is none of theirs is refused.
 *   - **Bounded.** The assistant takes 24,000 bytes of one result
 *     (`tool-loop.ts`). A long series keeps the last day of each week, and
 *     what is left out is said.
 */
import { cycleLabel } from '@/app-layer/domain/pm/cycle';
import { fromEpochDay, isoWeekday, toEpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import { assertCanViewAnalytics } from '@/app-layer/policies/pm/analytics';
import { assertCanReadCycles } from '@/app-layer/policies/pm/cycle';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { CycleRepository } from '@/app-layer/repositories/pm/CycleRepository';
import { GoalRepository } from '@/app-layer/repositories/pm/GoalRepository';
import { InitiativeRepository } from '@/app-layer/repositories/pm/InitiativeRepository';
import { LabelRepository } from '@/app-layer/repositories/pm/LabelRepository';
import { MilestoneRepository } from '@/app-layer/repositories/pm/MilestoneRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
import { WorkItemTypeRepository } from '@/app-layer/repositories/pm/WorkItemTypeRepository';
import { parseForecastQuery } from '@/app-layer/schemas/pm/analytics.schemas';
import type { RequestContext } from '@/app-layer/types';
import type { ForecastHistoryWeeks } from '@/app-layer/domain/pm/forecast/sample';
import { notFound } from '@/lib/errors/types';
import { workspaceTranslator } from '@/lib/i18n/workspace-text';
import { chancePercent, LIKELY } from '@/lib/pm/analytics/chance';
import { DEFAULT_ANALYTICS_WINDOW_WEEKS, type AnalyticsFrame, type AnalyticsMeasure, type ForecastResponse, type PercentileSummary } from '@/lib/pm/analytics/types';
import { runInPmReadContext } from '@/lib/pm/db-context';

import { getAnalyticsCounts, getAnalyticsToday, getDurations, getFlow, getThroughput } from './analytics';
import { getForecast } from './analytics-forecast';
import { getCycle, getCycleBurnUp } from './cycle';
import { assertMayFilterByGoals } from './work-item';

/** What an answer may be narrowed by. Never a person, and never words: see the header. */
export const ASSISTANT_SCOPE_FILTERS = ['projectId', 'teamId', 'cycleId', 'milestoneId', 'goalId', 'initiativeId', 'typeId', 'labelId', 'priority'] as const;
/** Each as the list reads it: one id, or several joined with commas. */
export type AssistantScopeFilters = Partial<Record<(typeof ASSISTANT_SCOPE_FILTERS)[number], string>>;

export const ANALYTICS_QUESTIONS = ['counts', 'throughput', 'durations', 'flow', 'burn_up'] as const;
export type AnalyticsQuestion = (typeof ANALYTICS_QUESTIONS)[number];

/** The most rows of a series drawn by day; past it, the last day of each week. */
export const ANSWER_DAYS = 35;
/** The newest days or weeks of a throughput; a year of weeks fits. */
export const ANSWER_BINS = 60;
/** The items longest in progress that are named. */
export const ANSWER_OLDEST_ITEMS = 10;
const TITLE_MAX = 200;

interface Named {
    id: string;
    name: string;
}

/** What an answer is about, by name. `everything`: no filter, so all the work the person may see. */
export interface AnswerScope {
    everything: boolean;
    /** `archived`: the pages count none of its open work, and neither does an answer. */
    projects?: Array<Named & { key: string; archived?: true }>;
    teams?: Named[];
    cycles?: Named[];
    milestones?: Array<Named & { projectKey: string; archived?: true }>;
    goals?: Named[];
    initiatives?: Named[];
    types?: Named[];
    labels?: Named[];
    priorities?: string[];
}

const idsOf = (value: string | undefined): string[] => [...new Set((value ?? '').split(',').map((x) => x.trim()).filter(Boolean))];

/** The records in the order they were asked for; one that is missing, or not the person's to see, refuses the question. */
function named<T extends { id: string }, R>(filter: keyof AssistantScopeFilters, ids: readonly string[], rows: readonly T[], as: (row: T) => R | null): R[] | undefined {
    if (ids.length === 0) return undefined;
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids.map((id) => {
        const row = byId.get(id);
        const record = row === undefined ? null : as(row);
        if (record === null) throw notFound(`Nothing this person may see has the id given in ${filter}.`, { reason: 'SCOPE_NOT_FOUND', filter });
        return record;
    });
}

/**
 * The scope by name, and the filters as the page that shows it sets them, since a
 * forecast's draws follow from its filters. A cycle's page asks with its team and a
 * milestone's with its project. Narrowed by anything else, the page is the list
 * with exactly these filters (`forecastView` in `lib/modules/pm/assistant-records.ts`).
 */
async function scopeOf(ctx: RequestContext, filters: AssistantScopeFilters): Promise<{ over: AnswerScope; filters: AssistantScopeFilters }> {
    await assertCanViewAnalytics(ctx);
    await assertMayFilterByGoals(ctx, filters);
    if (filters.cycleId) await assertCanReadCycles(ctx);
    const ids = Object.fromEntries(ASSISTANT_SCOPE_FILTERS.map((f) => [f, idsOf(filters[f])])) as Record<(typeof ASSISTANT_SCOPE_FILTERS)[number], string[]>;
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const cycles = (await Promise.all(ids.cycleId.map((id) => CycleRepository.getById(db, ctx, id)))).filter((c) => c !== null);
        const initiatives = (await Promise.all(ids.initiativeId.map((id) => InitiativeRepository.getAny(db, ctx, id)))).filter((i) => i !== null);
        const milestones = await MilestoneRepository.byIds(db, ctx, ids.milestoneId);
        const projects = await ProjectRepository.visibleByIds(db, ctx, v, [...new Set([...ids.projectId, ...milestones.map((m) => m.projectId)])]);
        const projectOf = new Map(projects.map((p) => [p.id, p]));
        const over: AnswerScope = {
            everything: Object.values(ids).every((list) => list.length === 0),
            projects: named('projectId', ids.projectId, projects, (p) => ({ id: p.id, key: p.keyPrefix, name: p.name, ...(p.archivedAt ? { archived: true } : {}) })),
            teams: named('teamId', ids.teamId, ids.teamId.length === 0 ? [] : await TeamRepository.list(db, ctx), (t) => ({ id: t.id, name: t.name })),
            cycles: named('cycleId', ids.cycleId, cycles, (c) => ({ id: c.id, name: cycleLabel(c) })),
            milestones: named('milestoneId', ids.milestoneId, milestones, (m) => {
                const project = projectOf.get(m.projectId);
                return project ? { id: m.id, name: m.name, projectKey: project.keyPrefix, ...(project.archivedAt ? { archived: true } : {}) } : null;
            }),
            goals: named('goalId', ids.goalId, await GoalRepository.getManyLite(db, ctx, ids.goalId), (g) => (g.deletedAt ? null : { id: g.id, name: g.title })),
            initiatives: named('initiativeId', ids.initiativeId, initiatives, (i) => (i.deletedAt ? null : { id: i.id, name: i.name })),
            types: named('typeId', ids.typeId, ids.typeId.length === 0 ? [] : await WorkItemTypeRepository.list(db, ctx, { includeArchived: true }), (t) => ({ id: t.id, name: t.name })),
            labels: named('labelId', ids.labelId, await LabelRepository.getMany(db, ctx, ids.labelId), (l) => ({ id: l.id, name: l.name })),
            priorities: ids.priority.length === 0 ? undefined : ids.priority,
        };
        const asked: AssistantScopeFilters = Object.fromEntries(Object.entries(ids).flatMap(([f, list]) => (list.length === 0 ? [] : [[f, list.join(',')]])));
        if (Object.keys(asked).length === 1) {
            if (cycles.length === 1) asked.teamId = cycles[0]!.teamId;
            if (milestones.length === 1) asked.projectId = milestones[0]!.projectId;
        }
        return { over, filters: asked };
    });
}

/** The period asked for, as the Analytics page's own: its last 12 weeks, ending today, unless a day is named. */
async function periodOf(ctx: RequestContext, asked: { from?: string; to?: string }, now: Date): Promise<{ from: string; to: string }> {
    const to = asked.to ?? (await getAnalyticsToday(ctx, now)).today;
    return { from: asked.from ?? fromEpochDay(toEpochDay(to) - 7 * DEFAULT_ANALYTICS_WINDOW_WEEKS + 1), to };
}

const headOf = (over: AnswerScope, frame: AnalyticsFrame) => ({
    over,
    period: { from: frame.from, to: frame.to, today: frame.asOf, timeZone: frame.timeZone, note: 'Both days are in it. Days after today are not counted.' },
});

/** The rows of a daily series an answer holds: every day of a short one, else the last day of each week and the last of all. */
function weekEnds<T extends { date: string }>(rows: readonly T[], resolution: 'day' | 'week'): { rows: readonly T[]; note?: string } {
    if (rows.length <= ANSWER_DAYS) return resolution === 'week' ? { rows, note: 'The last day of each week.' } : { rows };
    return {
        rows: rows.filter((r, i) => i === rows.length - 1 || isoWeekday(toEpochDay(r.date)) === 7),
        note: 'The last day of each week and the latest day; the days between are left out.',
    };
}

/** Hours arrive from the reads as minutes (`BurnUpData`). */
const inUnit = (measure: AnalyticsMeasure, value: number): number => (measure === 'hours' ? Math.round(value / 6) / 10 : value);

const UNIT: Readonly<Record<AnalyticsMeasure, string>> = { items: 'work items', points: 'estimate points', hours: 'estimated hours' };

/** A burn-up's days, a cycle's or a scope's. */
function burnUpDays(measure: AnalyticsMeasure, points: ReadonlyArray<{ date: string; scope: number; started: number; completed: number; unestimated?: number }>, resolution: 'day' | 'week' = 'day') {
    const { rows, note } = weekEnds(points, resolution);
    return {
        unit: UNIT[measure],
        columns: {
            inScope: 'Everything planned at the end of that day, cancelled work left out.',
            startedOrDone: 'Of that, what was in progress or done.',
            done: 'Of that, what was done.',
            ...(measure === 'items' ? {} : { itemsWithoutEstimate: 'Work items in scope with no estimate, which add nothing to the other numbers.' }),
        },
        ...(note === undefined ? {} : { note }),
        rows: rows.map((p) => ({
            date: p.date,
            inScope: inUnit(measure, p.scope),
            startedOrDone: inUnit(measure, p.started),
            done: inUnit(measure, p.completed),
            ...(p.unestimated === undefined ? {} : { itemsWithoutEstimate: p.unestimated }),
        })),
    };
}

type Words = Awaited<ReturnType<typeof workspaceTranslator>>;

/** How long the finished items took: nearest-rank percentiles, or the page's sentence for none. */
const daysTaken = (about: string, summary: PercentileSummary, words: Words) =>
    summary.p50 === null || summary.p85 === null || summary.p95 === null
        ? { about, items: summary.count, none: words('durations.noneDone') }
        : { about, unit: 'working days', items: summary.count, halfWithin: summary.p50, within85Percent: summary.p85, within95Percent: summary.p95 };

export interface AnalyticsAsked extends AssistantScopeFilters {
    measure: AnalyticsQuestion;
    from?: string;
    to?: string;
    /** For throughput. */
    by?: 'day' | 'week';
    /** For a burn-up. */
    unit?: AnalyticsMeasure;
}

/** One of the Analytics page's measures. The words are the page's English ones: the model answers in the person's language. */
export async function answerAnalytics(ctx: RequestContext, { measure, from, to, by = 'week', unit = 'items', ...asked }: AnalyticsAsked, now: Date = new Date()) {
    const { over, filters } = await scopeOf(ctx, asked);
    const query = { ...filters, ...(await periodOf(ctx, { from, to }, now)) };
    const words = await workspaceTranslator('en', 'modules.pm.analytics');
    switch (measure) {
        case 'counts': {
            const c = await getAnalyticsCounts(ctx, query, now);
            return {
                measure,
                ...headOf(over, c),
                unit: 'work items',
                now: { open: c.open, inProgress: c.started, about: 'At this moment, whatever the period. Open is all work neither done nor cancelled, that in progress included; archived projects are left out.' },
                inPeriod: { done: c.doneInWindow, created: c.createdInWindow, about: 'Done and created in the period. Created counts items that still exist.' },
            };
        }
        case 'throughput': {
            const t = await getThroughput(ctx, { ...query, bin: by }, now);
            const bins = t.bins.slice(-ANSWER_BINS);
            const earlier = t.bins.length - bins.length;
            return {
                measure,
                ...headOf(over, t),
                unit: 'work items done',
                total: t.total,
                median: t.median,
                medianAbout:
                    t.median !== null
                        ? by === 'week'
                            ? 'Half of the weeks had this many or fewer. A week that the period cuts is not counted here.'
                            : 'Half of the days had this many or fewer.'
                        : words('throughput.summaryNoMedian', { total: t.total }),
                ...(earlier > 0 ? { note: `The newest ${bins.length} ${by}s; ${earlier} earlier ones are left out of the rows and counted in the total.` } : {}),
                rows: bins.map((b) => ({ from: b.start, to: b.end, done: b.count, ...(b.whole ? {} : { partOfAWeek: true }) })),
            };
        }
        case 'durations': {
            const d = await getDurations(ctx, { ...query, measure: 'cycle' }, now);
            return {
                measure,
                ...headOf(over, d),
                cycleTime: daysTaken(words('durations.cycleAbout'), d.cycleTime, words),
                leadTime: daysTaken(words('durations.leadAbout'), d.leadTime, words),
                doneWithoutStarting: { items: d.doneWithoutStarting, about: 'Done in the period with no recorded start, so with no cycle time.' },
                inProgressNow: {
                    items: d.ageTotal,
                    about: `Open work items that have started, at this moment. The ${ANSWER_OLDEST_ITEMS} longest in progress are named, the longest first.`,
                    longest: d.age.slice(0, ANSWER_OLDEST_ITEMS).map((a) => ({ id: a.workItemId, key: a.key, title: a.title.slice(0, TITLE_MAX), startedOn: a.startedOn, workingDaysSinceStart: a.age })),
                },
            };
        }
        case 'flow': {
            const f = await getFlow(ctx, query, now);
            const { rows, note } = weekEnds(f.days, f.resolution);
            return {
                measure,
                ...headOf(over, f),
                unit: 'work items at the end of each day',
                columns: { backlog: 'In a backlog status.', notStarted: 'Planned and not started.', inProgress: 'Started.', done: "Done since the period's first day." },
                ...(note === undefined ? {} : { note }),
                rows: rows.map((r) => ({ date: r.date, backlog: r.backlog, notStarted: r.unstarted, inProgress: r.started, done: r.done })),
            };
        }
        case 'burn_up': {
            const f = await getFlow(ctx, { ...query, burnUp: true, measure: unit }, now);
            return { measure, ...headOf(over, f), unitsOffered: f.burnUp?.measures ?? [], days: burnUpDays(unit, f.burnUp?.points ?? [], f.resolution) };
        }
    }
}

/** How one cycle is going, as its page shows it: its counts now, and its burn-up. */
export async function answerCycleProgress(ctx: RequestContext, { cycleId, unit = 'items' }: { cycleId: string; unit?: AnalyticsMeasure }, now: Date = new Date()) {
    const cycle = await getCycle(ctx, cycleId);
    const burnUp = await getCycleBurnUp(ctx, cycleId, now, unit);
    const words = await workspaceTranslator('en', 'modules.pm.cycles.burnUp');
    const { scope, started, completed } = cycle.counts;
    return {
        cycle: { id: cycle.id, name: cycleLabel(cycle), team: cycle.team.name, startsOn: cycle.startsOn, endsOn: cycle.endsOn, status: cycle.status, daysLeft: cycle.daysLeft },
        now: {
            unit: 'work items',
            inScope: scope,
            startedOrDone: started,
            done: completed,
            notDone: scope - completed,
            about: 'At this moment, of the work the person may see. Work that is done is in startedOrDone too, and cancelled work is in none of them.',
        },
        unitsOffered: burnUp.measures,
        days: burnUp.points.length === 0 ? { none: words('empty') } : { ...burnUpDays(unit, burnUp.points), ...(burnUp.truncated ? { partial: words('truncated') } : {}) },
    };
}

/** Why a forecast gives no date, or `null`, with the page's sentence. */
function refusalOf(f: ForecastResponse, words: Words): string | null {
    if (f.refused === null) return null;
    const { reason, ...counts } = f.refused;
    return words(`refused.${reason}`, counts);
}

/**
 * When the open work of a scope is likely to be done, as its page says it:
 * three dates and never one, what they rest on and assume, or why there are
 * none. The distribution and the curve stay on the page.
 */
export async function answerForecast(
    ctx: RequestContext,
    { historyWeeks, share, ...asked }: AssistantScopeFilters & { historyWeeks?: ForecastHistoryWeeks; share?: number },
    now: Date = new Date(),
) {
    const { over, filters } = await scopeOf(ctx, asked);
    // Read as the page's own address is: what the filters are written as is part of what the draws follow from.
    const f = await getForecast(ctx, { ...parseForecastQuery(new URLSearchParams(filters)), historyWeeks, share, record: true }, now);
    const words = await workspaceTranslator('en', 'modules.pm.analytics.forecast');
    const { projects, team, kind } = f.basedOn;
    const names = projects.slice(0, ANSWER_OLDEST_ITEMS).map((p) => p.name);
    const more = projects.length - names.length;
    const counted = { completions: f.history.completions, weeks: f.history.weeks };
    const likely = f.likely;
    const archived = [...(over.projects ?? []), ...(over.milestones ?? [])].some((r) => r.archived);
    return {
        over,
        today: f.asOf,
        timeZone: f.timeZone,
        openWorkItems: f.remaining,
        // With nothing open the read counts no history, and its nought would be told as a figure.
        ...(f.remaining === 0
            ? {}
            : {
                  basedOn:
                      kind === 'team'
                          ? words('basedOn.team', { team: team?.name ?? '', ...counted })
                          : kind === 'workspace'
                            ? words('basedOn.workspace', counted)
                            : words('basedOn.projects', { names: more > 0 ? `${names.join(', ')} (+${more})` : names.join(', '), ...counted }),
                  assumes: f.share === 100 ? words('assumesAll') : words('assumes', { share: f.share }),
              }),
        ...(archived ? { archivedWork: 'Open work of an archived project is not counted here and gets no forecast. It may still have some.' } : {}),
        ...(likely === null
            ? { noForecast: refusalOf(f, words) }
            : {
                  likelyDone: LIKELY.map((p) => ({ chance: words(`likely.${p}`), by: likely[p].beyond ? words('likely.later', { date: likely[p].date }) : likely[p].date })),
                  about: 'Likely dates, never a promise: say the chance with the date, and what the forecast assumes.',
                  ...(f.cautions.length > 0 ? { caution: words('caution') } : {}),
              }),
        ...(f.due === null
            ? { dueDate: f.scope.dueDate }
            : { dueDate: f.due.date, chanceByDueDate: f.due.passed || f.due.finished === null ? words('duePassed', { date: f.due.date }) : words('due', { percent: chancePercent(f.due.finished, f.trials), date: f.due.date }) }),
        ...(f.record.status === 'SHOWN'
            ? {
                  earlierForecasts: words('how.record.SHOWN', {
                      scorable: f.record.p85.scorable,
                      held: f.record.p85.held,
                      size: f.record.size,
                      p50Held: f.record.p50.held,
                      p50: f.record.p50.scorable,
                      p95Held: f.record.p95.held,
                      p95: f.record.p95.scorable,
                  }),
              }
            : {}),
    };
}
