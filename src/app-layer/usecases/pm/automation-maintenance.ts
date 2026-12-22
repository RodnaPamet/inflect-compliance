/**
 * Automation's sweep and purge of one workspace (Islestone modules A35b and A36a;
 * Islestone's `jobs/automation.ts`, sub-phase 5.1a, same licensor; its owner
 * decisions 621 to 623 and 628), run as the workspace's system user.
 *
 * Every quarter of an hour (`pm-automation-sweep`; Islestone's watchdog, which
 * ran every five minutes):
 *
 *   1. the recurring rules whose time has come fire (A36a,
 *      `automation-schedule.ts`);
 *   2. an execution running past its rule's timeout (15 minutes without one)
 *      is `TIMED_OUT`, and one nobody claimed in 30 minutes is `FAILED`
 *      `NEVER_STARTED`. What a timed-out one had written stays written, and it
 *      is not run again;
 *   3. an event recorded, or due, two minutes ago that nobody is handling is
 *      queued again: the queue was down, or its worker stopped.
 *
 * Nightly (`pm-automation-purge`): executions older than 90 days, the hours'
 * counts older than two days and the events given up a week ago, with one
 * counts-only audit entry when executions went.
 */
import { logEvent } from '@/app-layer/events/audit';
import { AutomationEventRepository } from '@/app-layer/repositories/pm/AutomationEventRepository';
import { AutomationExecutionRepository, AutomationUsageRepository } from '@/app-layer/repositories/pm/AutomationExecutionRepository';
import type { RequestContext } from '@/app-layer/types';
import { recordAutomationExecution } from '@/lib/pm/automation/metrics';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';

import { enqueueAutomationEvents } from './automation-enqueue';
import { fireRecurringRules, type RecurringSweepOutcome } from './automation-schedule';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** A running execution's longest time when its rule names none. */
export const AUTOMATION_DEFAULT_TIMEOUT_MINUTES = 15;
/** An execution nobody claimed in this long never started. */
export const AUTOMATION_UNCLAIMED_MINUTES = 30;
/** An event this old that nobody holds is queued again. */
const EVENT_WAITING_MS = 2 * MINUTE_MS;
/** The rows of each kind one sweep takes; the next one goes on. */
const SWEEP_PAGE = 200;

export const AUTOMATION_EXECUTION_RETENTION_DAYS = 90;
const USAGE_RETENTION_DAYS = 2;
const GIVEN_UP_RETENTION_DAYS = 7;
const PURGE_PAGE = 1_000;
const PURGE_PAGES = 100;

export interface AutomationSweepOutcome extends RecurringSweepOutcome {
    timedOut: number;
    neverStarted: number;
    /** Events queued again, and those the queue would not take. */
    queued: number;
    notQueued: number;
}

export async function sweepWorkspaceAutomation(ctx: RequestContext, now: Date = new Date()): Promise<AutomationSweepOutcome> {
    const recurring = await fireRecurringRules(ctx, now);
    const ended = await runInPmContext(ctx, async (db) => {
        const running = await AutomationExecutionRepository.runningSince(db, ctx, new Date(now.getTime() - MINUTE_MS), SWEEP_PAGE);
        const late = running.filter((r) => now.getTime() - r.startedAt!.getTime() >= (r.rule.timeoutMinutes ?? AUTOMATION_DEFAULT_TIMEOUT_MINUTES) * MINUTE_MS);
        const timedOut: typeof late = [];
        for (const row of late) {
            // guardrail-allow: n+1 — one conditional write per late execution, at most SWEEP_PAGE.
            if (await AutomationExecutionRepository.settle(db, ctx, row.id, { status: 'TIMED_OUT', failureReason: 'TIMED_OUT' }, now)) timedOut.push(row);
        }
        const pending = await AutomationExecutionRepository.pendingSince(db, ctx, new Date(now.getTime() - AUTOMATION_UNCLAIMED_MINUTES * MINUTE_MS), SWEEP_PAGE);
        const neverStarted: typeof pending = [];
        for (const row of pending) {
            // guardrail-allow: n+1 — one conditional write per unclaimed execution, at most SWEEP_PAGE.
            if (await AutomationExecutionRepository.endPending(db, ctx, row.id, 'FAILED', 'NEVER_STARTED', now)) neverStarted.push(row);
        }
        return { timedOut, neverStarted };
    });
    for (const row of ended.timedOut) recordAutomationExecution({ status: 'TIMED_OUT', reason: 'TIMED_OUT', cause: row.triggeredBy });
    for (const row of ended.neverStarted) recordAutomationExecution({ status: 'FAILED', reason: 'NEVER_STARTED', cause: row.triggeredBy });

    const waiting = await runInPmReadContext(ctx, (db) => AutomationEventRepository.waiting(db, ctx, new Date(now.getTime() - EVENT_WAITING_MS), now, SWEEP_PAGE));
    const queued = await enqueueAutomationEvents(ctx.tenantId, waiting, Math.floor(now.getTime() / (15 * MINUTE_MS)));
    return { ...recurring, timedOut: ended.timedOut.length, neverStarted: ended.neverStarted.length, queued, notQueued: waiting.length - queued };
}

export interface AutomationPurgeOutcome {
    executions: number;
    usageRows: number;
    events: number;
}

export async function purgeWorkspaceAutomation(ctx: RequestContext, now: Date = new Date()): Promise<AutomationPurgeOutcome> {
    const before = (days: number) => new Date(now.getTime() - days * DAY_MS);
    let executions = 0;
    for (let page = 0; page < PURGE_PAGES; page++) {
        // guardrail-allow: n+1 — a batched drain: each pass deletes one bounded page in its own transaction.
        const gone = await runInPmContext(ctx, (db) => AutomationExecutionRepository.purgePage(db, ctx, before(AUTOMATION_EXECUTION_RETENTION_DAYS), PURGE_PAGE));
        executions += gone;
        if (gone < PURGE_PAGE) break;
    }
    return runInPmContext(ctx, async (db) => {
        const usageRows = await AutomationUsageRepository.purgeBefore(db, ctx, before(USAGE_RETENTION_DAYS));
        const events = await AutomationEventRepository.purgeGivenUp(db, ctx, before(GIVEN_UP_RETENTION_DAYS));
        if (executions > 0) {
            await logEvent(db, ctx, {
                action: 'AUTOMATION_EXECUTIONS_PURGED',
                entityType: 'PmAutomationExecution',
                entityId: ctx.tenantId,
                details: `Purged ${executions} automation execution(s) older than ${AUTOMATION_EXECUTION_RETENTION_DAYS} days`,
                detailsJson: { category: 'data_lifecycle', operation: 'purged', recordCount: executions, model: 'PmAutomationExecution' },
                metadata: { executions, retentionDays: AUTOMATION_EXECUTION_RETENTION_DAYS },
            });
        }
        return { executions, usageRows, events };
    });
}
