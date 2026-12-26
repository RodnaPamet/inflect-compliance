/**
 * Rules on a date and on a schedule, fired (Islestone module A36a; Islestone's
 * `jobs/automation-schedules.ts` and `usecases/automation-schedule.ts`,
 * sub-phase 5.1d, same licensor; its owner decisions 620, 622, 632 and 633), run
 * as the workspace's system user:
 *
 *   - **nightly, at 00:20** (`pm-automation-date-sweep`): for each On rule on a
 *     date, the open items and the milestones due, or the cycles starting, so
 *     many days from today, with yesterday's made up;
 *   - **every quarter of an hour**, at the head of `pm-automation-sweep`: each On
 *     recurring rule whose time has come fires once, for the latest time missed
 *     within 24 hours, and moves on to its next.
 *
 * A fire is an event of the outbox for that rule alone. Islestone handed it to
 * its queue; here it is written in the sweep's own transaction, so a recurring
 * rule moves on exactly when its fire is recorded, and the engine does the rest.
 *
 * More fires than an hour holds are spread over the next ones: a rule and the
 * workspace each take four fifths of their hourly limit, which leaves room for
 * what people do. A fire that ran, or that the rule's filter refuses, takes no
 * place in an hour.
 *
 * "Today" is the date in `NOTIFICATIONS_TZ`, as the due reminders and the cycles
 * read it. A schedule's time is its working calendar's: the project's team's for
 * a project's rule, else the workspace's.
 */
import { dateFire, datesFiringBy, latestMissedFire, nextRecurringFire, type ScheduleCalendar } from '@/app-layer/domain/pm/automation-schedule';
import { epochDayToDate, todayIn, type EpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import { openProjects } from '@/app-layer/policies/pm/project-visibility';
import { AutomationExecutionRepository, AutomationUsageRepository } from '@/app-layer/repositories/pm/AutomationExecutionRepository';
import { AutomationRuleRepository, type EngineRule } from '@/app-layer/repositories/pm/AutomationRuleRepository';
import { CycleRepository } from '@/app-layer/repositories/pm/CycleRepository';
import { MilestoneRepository } from '@/app-layer/repositories/pm/MilestoneRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import { env } from '@/env';
import type { PrismaTx } from '@/lib/db-context';
import { logger } from '@/lib/observability/logger';
import { matchesFilter } from '@/lib/pm/automation/filters';
import { DATE_TRIGGERS, parseScheduleConfig, RECURRING_RULES_MAX, RECURRING_TRIGGER, type DateTriggerName, type ScheduleConfig } from '@/lib/pm/automation/schedule';
import { todayClock } from '@/lib/pm/clock';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';

import { recordRuleEvent } from './automation-events';
import { resolveWorkingCalendars } from './working-calendar';

const HOUR_MS = 3_600_000;
/** The quarter-hour pass starts on the quarter, so a time a moment ahead of its clock has come. */
const RECURRING_TOLERANCE_MS = 60_000;
/** The date rules one workspace's sweep reads, and what one of them fires for; past either, a truncation is logged. */
export const DATE_RULES_PER_SWEEP = 500;
export const DATE_FIRES_PER_RULE = 2_000;

// ─── A rule's calendar and its next time ──────────────────────────────────

async function scheduleCalendarFor(db: PrismaTx, ctx: RequestContext, projectId: string | null): Promise<ScheduleCalendar> {
    const teamId = (projectId && (await ProjectRepository.getAny(db, ctx, projectId))?.teamId) || null;
    const { timeZone, compiled } = (await resolveWorkingCalendars(db, ctx, teamId ? [teamId] : [])).forTeam(teamId);
    return { timeZone, compiled };
}

/** The next fire a save stores: an On recurring rule's first time after `after`, else none. */
export async function nextFireFor(db: PrismaTx, ctx: RequestContext, rule: { status: string; projectId: string | null; schedule: ScheduleConfig | null }, after: Date): Promise<Date | null> {
    if (rule.status !== 'ENABLED' || rule.schedule?.kind !== 'RECURRING') return null;
    return nextRecurringFire(rule.schedule, await scheduleCalendarFor(db, ctx, rule.projectId), after);
}

// ─── Spreading ────────────────────────────────────────────────────────────

/** How many fires an hour takes of a rule and of the workspace. */
interface HourlyShare {
    rule: number;
    workspace: number;
}

async function hourlyShare(db: PrismaTx, ctx: RequestContext): Promise<HourlyShare> {
    const limits = await AutomationUsageRepository.limits(db, ctx);
    const share = (limit: number) => Math.max(1, Math.floor(limit * 0.8));
    return { rule: share(limits.ruleHourlyLimit), workspace: share(limits.workspaceHourlyLimit) };
}

/** When a rule's `ofRule`-th fire of a sweep, the workspace's `ofWorkspace`-th, is handled: `null` at once, else whole hours on. */
export function fireDueAt(ofRule: number, ofWorkspace: number, share: HourlyShare, now: Date): Date | null {
    const hours = Math.max(Math.floor(ofRule / share.rule), Math.floor(ofWorkspace / share.workspace));
    return hours === 0 ? null : new Date(now.getTime() + hours * HOUR_MS);
}

function logFailure(rule: EngineRule, err: unknown): void {
    logger.error('an automation rule could not be fired', { component: 'pm-automation', ruleId: rule.id, triggerEvent: rule.triggerEvent, err: err instanceof Error ? err : new Error(String(err)) });
}

// ─── Recurring rules ──────────────────────────────────────────────────────

export interface RecurringSweepOutcome {
    /** Rules that fired, and those moved on because every time missed was too old. */
    recurringFired: number;
    recurringSkipped: number;
    /** Rules that could not be fired; the next sweep tries them again. */
    recurringFailed: number;
}

/** Fire the recurring rules whose time has come, each in a transaction of its own. */
export async function fireRecurringRules(ctx: RequestContext, now: Date = new Date()): Promise<RecurringSweepOutcome> {
    const by = new Date(now.getTime() + RECURRING_TOLERANCE_MS);
    const outcome: RecurringSweepOutcome = { recurringFired: 0, recurringSkipped: 0, recurringFailed: 0 };
    const { due, share } = await runInPmReadContext(ctx, async (db) => ({
        due: await AutomationRuleRepository.scheduled(db, ctx, [RECURRING_TRIGGER], by, RECURRING_RULES_MAX),
        share: await hourlyShare(db, ctx),
    }));
    for (const rule of due) {
        try {
            // guardrail-allow: n+1 — one rule at a time, at most RECURRING_RULES_MAX, so one that cannot be fired holds up no other.
            const fired = await runInPmContext(ctx, (db) => fireRecurringRule(db, ctx, rule, by, fireDueAt(0, outcome.recurringFired, share, now)));
            if (fired !== null) outcome[fired ? 'recurringFired' : 'recurringSkipped'] += 1;
        } catch (err) {
            outcome.recurringFailed += 1;
            logFailure(rule, err);
        }
    }
    return outcome;
}

/** Move one rule on to its next time and record the fire it missed. `false`: every time missed was too old. `null`: somebody else moved it. */
async function fireRecurringRule(db: PrismaTx, ctx: RequestContext, rule: EngineRule, by: Date, dueAt: Date | null): Promise<boolean | null> {
    const schedule = parseScheduleConfig(rule.scheduleConfigJson);
    if (schedule?.kind !== 'RECURRING' || !rule.nextFireAt) return null;
    const on = await scheduleCalendarFor(db, ctx, rule.projectId);
    if (!(await AutomationRuleRepository.claimFire(db, ctx, rule.id, rule.nextFireAt, nextRecurringFire(schedule, on, by)))) return null;
    const fire = latestMissedFire(schedule, on, rule.nextFireAt, by);
    if (!fire) return false;
    const scheduledFor = fire.toISOString();
    recordRuleEvent(db, ctx, rule.id, { event: 'RULE_SCHEDULE_FIRED', entityId: rule.id, stableKey: scheduledFor, data: { projectId: rule.projectId, scheduledFor } }, dueAt);
    return true;
}

// ─── Rules on a date ──────────────────────────────────────────────────────

export interface DateSweepOutcome {
    rules: number;
    fired: number;
    /** Rules that could not be fired tonight; tomorrow's sweep makes tonight's dates up. */
    failed: number;
}

/** One fire found: its key, what its event says, and the recording of it. */
interface DateFire {
    stableKey: string;
    data: Record<string, unknown>;
    record: (dueAt: Date | null) => void;
}

/** What one rule fires for by `today`, at most `DATE_FIRES_PER_RULE` and one more. */
async function firesOf(db: PrismaTx, ctx: RequestContext, rule: EngineRule, today: EpochDay): Promise<DateFire[]> {
    const schedule = parseScheduleConfig(rule.scheduleConfigJson);
    if (schedule?.kind !== 'DATE') return [];
    const { offsetDays } = schedule;
    const days = datesFiringBy(today, offsetDays);
    const window = { from: epochDayToDate(days.from), to: epochDayToDate(days.to) };
    const take = DATE_FIRES_PER_RULE + 1;
    // A project's rule is about it alone, private or not; the workspace's is about the projects everybody sees (8.4b).
    const about = async () => (rule.projectId ? { kind: 'GRANTED' as const, projectIds: [rule.projectId] } : openProjects(db, ctx.tenantId));
    switch (rule.triggerEvent as DateTriggerName) {
        case 'WORK_ITEM_DUE': {
            const items = await WorkItemRepository.dueForAutomation(db, ctx, window, await about(), take);
            return items.map(({ id, projectId, teamId, version, dueDate }) => {
                const { stableKey, data: when } = dateFire(id, dueDate!, offsetDays);
                const data = { projectId, teamId, version, ...when };
                return { stableKey, data, record: (dueAt) => recordRuleEvent(db, ctx, rule.id, { event: 'WORK_ITEM_DUE', entityId: id, stableKey, data }, dueAt) };
            });
        }
        case 'MILESTONE_DUE': {
            const milestones = await MilestoneRepository.dueForAutomation(db, ctx, window, await about(), take);
            return milestones.map(({ id, projectId, dueDate }) => {
                const { stableKey, data: when } = dateFire(id, dueDate!, offsetDays);
                const data = { projectId, ...when };
                return { stableKey, data, record: (dueAt) => recordRuleEvent(db, ctx, rule.id, { event: 'MILESTONE_DUE', entityId: id, stableKey, data }, dueAt) };
            });
        }
        case 'CYCLE_STARTED': {
            // A cycle is its team's, so only the workspace's rules hear one (the save refuses a project's).
            const cycles = rule.projectId ? [] : await CycleRepository.startingIn(db, ctx, window, take);
            return cycles.map(({ id, teamId, startsOn }) => {
                const { stableKey, data: when } = dateFire(id, startsOn, offsetDays);
                const data = { projectId: null, teamId, ...when };
                return { stableKey, data, record: (dueAt) => recordRuleEvent(db, ctx, rule.id, { event: 'CYCLE_STARTED', entityId: id, stableKey, data }, dueAt) };
            });
        }
    }
}

/** Record one rule's fires, those that ran already and those its filter refuses left out. */
async function fireDateRule(db: PrismaTx, ctx: RequestContext, rule: EngineRule, today: EpochDay, dueAt: (ofRule: number) => Date | null): Promise<number> {
    const found = await firesOf(db, ctx, rule, today);
    if (found.length > DATE_FIRES_PER_RULE) logger.warn('an automation rule on a date matches more than one sweep fires', { component: 'pm-automation', ruleId: rule.id, read: DATE_FIRES_PER_RULE });
    const heard = found.slice(0, DATE_FIRES_PER_RULE).filter((fire) => matchesFilter(fire.data, rule.triggerFilterJson));
    const keyOf = (fire: DateFire) => `${rule.id}:${fire.stableKey}`;
    const ran = await AutomationExecutionRepository.ranKeys(db, ctx, heard.map(keyOf));
    const fresh = heard.filter((fire) => !ran.has(keyOf(fire)));
    fresh.forEach((fire, ofRule) => fire.record(dueAt(ofRule)));
    return fresh.length;
}

/** Fire the workspace's rules on a date that comes today, the most urgent first, each in a transaction of its own. */
export async function fireDateRules(ctx: RequestContext, now: Date = new Date()): Promise<DateSweepOutcome> {
    const timeZone = env.NOTIFICATIONS_TZ;
    const today = todayIn(timeZone, todayClock(timeZone, now));
    const { read, share } = await runInPmReadContext(ctx, async (db) => ({
        read: await AutomationRuleRepository.scheduled(db, ctx, DATE_TRIGGERS, null, DATE_RULES_PER_SWEEP + 1),
        share: await hourlyShare(db, ctx),
    }));
    if (read.length > DATE_RULES_PER_SWEEP) logger.warn('a workspace has more automation rules on a date than one sweep fires', { component: 'pm-automation', read: DATE_RULES_PER_SWEEP });
    const rules = read.slice(0, DATE_RULES_PER_SWEEP);
    const outcome: DateSweepOutcome = { rules: rules.length, fired: 0, failed: 0 };
    for (const rule of rules) {
        try {
            // guardrail-allow: n+1 — one rule at a time, at most DATE_RULES_PER_SWEEP, each its own bounded read and one write.
            outcome.fired += await runInPmContext(ctx, (db) => fireDateRule(db, ctx, rule, today, (ofRule) => fireDueAt(ofRule, outcome.fired + ofRule, share, now)));
        } catch (err) {
            outcome.failed += 1;
            logFailure(rule, err);
        }
    }
    return outcome;
}
