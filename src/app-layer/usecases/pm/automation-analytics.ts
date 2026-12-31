/**
 * The figures of the workspace's automation (Islestone module A35d; Islestone's
 * `usecases/automation-analytics.ts`, sub-phase 5.1b, same licensor), over the rules
 * and executions the reader sees (8.4b): executions
 * by day, the rules run most and the slowest, the commonest codes, and rates over
 * the executions that finished. Ids, codes, counts and times only, worked out on
 * every read and never stored.
 */
import { assertCanReadAutomations } from '@/app-layer/policies/pm/automation';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { AutomationExecutionRepository, type MeasuredExecution } from '@/app-layer/repositories/pm/AutomationExecutionRepository';
import { AutomationRuleRepository } from '@/app-layer/repositories/pm/AutomationRuleRepository';
import type { RequestContext } from '@/app-layer/types';
import type { AutomationAnalyticsData } from '@/lib/pm/automation/types';
import { runInPmReadContext } from '@/lib/pm/db-context';

/** The executions one read counts; a busier window says so (`truncated`). */
export const AUTOMATION_ANALYTICS_MAX_ROWS = 5_000;
const TOP_RULES = 10;
const SLOWEST_RULES = 5;
const TOP_REASONS = 10;
const DAY_MS = 86_400_000;

interface RuleFigures {
    count: number;
    succeeded: number;
    failed: number;
    timedOut: number;
    durationMs: number;
}

type Outcome = 'succeeded' | 'failed' | 'skipped' | 'other';
const OUTCOME_OF: Partial<Record<MeasuredExecution['status'], Outcome>> = { SUCCEEDED: 'succeeded', FAILED: 'failed', TIMED_OUT: 'failed', SKIPPED: 'skipped' };

/** `part` of `whole` as a percentage with one decimal; `null` of nothing. */
const percent = (part: number, whole: number) => (whole === 0 ? null : Math.round((part / whole) * 1000) / 10);
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The figures of a window's executions. */
export function summariseExecutions(rows: readonly MeasuredExecution[]) {
    const days = new Map<string, Record<Outcome, number>>();
    const rules = new Map<string, RuleFigures>();
    const reasons = new Map<string, number>();
    for (const row of rows) {
        const date = row.createdAt.toISOString().slice(0, 10);
        const day = days.get(date) ?? { succeeded: 0, failed: 0, skipped: 0, other: 0 };
        const rule = rules.get(row.ruleId) ?? { count: 0, succeeded: 0, failed: 0, timedOut: 0, durationMs: 0 };
        day[OUTCOME_OF[row.status] ?? 'other'] += 1;
        rule.count += 1;
        if (row.status === 'TIMED_OUT') rule.timedOut += 1;
        if (row.status === 'SUCCEEDED' || row.status === 'FAILED') {
            rule[row.status === 'SUCCEEDED' ? 'succeeded' : 'failed'] += 1;
            if (row.startedAt && row.finishedAt) rule.durationMs += Math.max(0, row.finishedAt.getTime() - row.startedAt.getTime());
        }
        if (row.failureReason) reasons.set(row.failureReason, (reasons.get(row.failureReason) ?? 0) + 1);
        days.set(date, day);
        rules.set(row.ruleId, rule);
    }
    const succeeded = [...rules.values()].reduce((sum, r) => sum + r.succeeded, 0);
    const failed = [...rules.values()].reduce((sum, r) => sum + r.failed, 0);
    const averageMs = (r: RuleFigures) => r.durationMs / (r.succeeded + r.failed);
    return {
        executions: [...days].sort(([a], [b]) => byText(a, b)).map(([date, figures]) => ({ date, ...figures })),
        reasons: [...reasons].sort((a, b) => b[1] - a[1] || byText(a[0], b[0])).slice(0, TOP_REASONS).map(([code, count]) => ({ code, count })),
        totalExecutions: rows.length,
        finishedExecutions: succeeded + failed,
        successRate: percent(succeeded, succeeded + failed),
        failureRate: percent(failed, succeeded + failed),
        topRules: [...rules]
            .sort((a, b) => b[1].count - a[1].count || byText(a[0], b[0]))
            .slice(0, TOP_RULES)
            .map(([ruleId, r]) => ({ ruleId, count: r.count, failed: r.failed + r.timedOut, successRate: percent(r.succeeded, r.succeeded + r.failed) })),
        slowestRules: [...rules]
            .filter(([, r]) => r.succeeded + r.failed > 0)
            .sort((a, b) => averageMs(b[1]) - averageMs(a[1]) || byText(a[0], b[0]))
            .slice(0, SLOWEST_RULES)
            .map(([ruleId, r]) => ({ ruleId, averageMs: Math.round(averageMs(r)), finished: r.succeeded + r.failed })),
    };
}

export async function getAutomationAnalytics(ctx: RequestContext, windowDays: number, now: Date = new Date()): Promise<AutomationAnalyticsData> {
    await assertCanReadAutomations(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const rows = await AutomationExecutionRepository.measuredSince(db, ctx, v, new Date(now.getTime() - windowDays * DAY_MS), AUTOMATION_ANALYTICS_MAX_ROWS + 1);
        const counts = await AutomationRuleRepository.counts(db, ctx, v);
        const summary = summariseExecutions(rows.slice(0, AUTOMATION_ANALYTICS_MAX_ROWS));
        const names = await AutomationRuleRepository.namesByIds(db, ctx, v, [...new Set([...summary.topRules, ...summary.slowestRules].map((r) => r.ruleId))]);
        const named = <T extends { ruleId: string }>(rules: readonly T[]) => rules.map((r) => ({ ...r, name: names.get(r.ruleId) ?? null }));
        return { windowDays, ...counts, ...summary, topRules: named(summary.topRules), slowestRules: named(summary.slowestRules), truncated: rows.length > AUTOMATION_ANALYTICS_MAX_ROWS };
    });
}
