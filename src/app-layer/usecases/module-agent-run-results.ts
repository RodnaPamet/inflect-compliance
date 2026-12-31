/**
 * Tell a module how the agent's run it asked for ended (Islestone module 6.3c;
 * U25). The other half of `./module-agent-runs.ts`.
 *
 * The triggers of migration `20270220100000_module_agent_runs` mark a request
 * ended and due the moment its run settles, whoever settled it. This sweep, run
 * every minute by `module-agent-run-results`, takes a bounded batch of due rows
 * across workspaces and, for each:
 *
 *   1. CLAIMS it: a conditional update that moves `nextAttemptAt` forward by a
 *      lease and counts the attempt, so two workers never hold one result.
 *   2. Ends a request that got no run within `MODULE_RUN_START_GRACE_MS`: the
 *      process that was starting it died, and one that is only slow starts none.
 *   3. CLOSES it unheard when the workspace no longer holds the module, and
 *      leaves it for later while the module may only be read: a plan that lapsed
 *      may be paid again, and the agent's answer is not lost to that.
 *   4. WORKS OUT the outcome from the run as the engine left it.
 *   5. CALLS the module's handler, in the workspace's own context, outside any
 *      transaction, and only then stamps `deliveredAt`.
 *
 * AT LEAST ONCE. A handler that threw is called again after `BACKOFF_MS`, and so
 * is one that returned to a process that died before the stamp. After
 * `MAX_ATTEMPTS`, about a day, the row is closed as GAVE_UP with an error in the
 * log, and `deliveredAt` stays empty, because the module never heard.
 *
 * No text is stored here or logged; of an error the log keeps its code, since a
 * module's or the database's message may quote what it was about. Closed rows are deleted after
 * `MODULE_AGENT_RUN_RETENTION_DAYS`, by this job, as the module outbox deletes
 * its own.
 *
 * @module app-layer/usecases/module-agent-run-results
 */
import { runInTenantContext } from '@/lib/db-context';
import { runInGlobalContext } from '@/lib/db/rls-middleware';
import { MODULE_STOP_MESSAGE, OPERATOR_ABORT_MESSAGE, stoppedAtGuard } from '@/lib/agentic/drivers/run-settlement';
import { failureCode } from '@/lib/errors/failure-code';
import { MODULE_AGENT_RUN_RETENTION_DAYS, type ModuleRunOutcome, type ModuleRunResult } from '@/lib/modules/agent-run-types';
import { MODULE_AGENT_RUN_HANDLERS } from '@/lib/modules/agent-runs';
import { recordModuleAgentRunResult } from '@/lib/observability/integration-metrics';
import { logger } from '@/lib/observability/logger';
import { readModuleAccessById } from '@/lib/server/module-grants.server';

import { guardEgress } from '../ai/guard';
import { buildTenantSystemJobContext } from '../context-system';
import { runsWithPersonalDataBeyond } from '../services/personal-run-text';
import type { RequestContext } from '../types';
import { settledRunAnswerText } from './a2a-run-answer';

/** Rows taken per sweep. The next sweep carries on. */
export const RESULT_SWEEP_BATCH = 50;
/** How long a claim holds a row before another sweep may take it. */
export const RESULT_CLAIM_LEASE_MS = 5 * 60_000;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** The wait after each failed attempt: quick at first, then long enough for a broken release to be replaced. */
export const RESULT_BACKOFF_MS: readonly number[] = [
    1 * MINUTE, 2 * MINUTE, 5 * MINUTE, 15 * MINUTE, 30 * MINUTE, 1 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR,
];
/** Attempts before a result is given up: the first, and one after each wait. */
export const RESULT_MAX_ATTEMPTS = RESULT_BACKOFF_MS.length + 1;

/** How long a result waits before it is looked at again, while its module may only be read. No attempt is counted. */
export const RESULT_READ_ONLY_WAIT_MS = 15 * MINUTE;

/** Closed rows one sweep deletes. */
const DELETE_BATCH = 1000;
/** A run queues at most this many proposals (`ENGINE_MAX_PROPOSALS_PER_RUN`). */
const PROPOSALS_MAX = 100;

type Closed = 'DELIVERED' | 'MODULE_GONE' | 'GAVE_UP';
type SweepOutcome = Closed | 'RETRYING' | 'SKIPPED';

export interface ModuleAgentRunSweepResult {
    due: number;
    delivered: number;
    retrying: number;
    closedUnheard: number;
    deleted: number;
}

export interface ModuleAgentRunSweepOptions {
    now?: Date;
    tenantId?: string;
    /** The modules' handlers; a test passes its own. */
    handlers?: typeof MODULE_AGENT_RUN_HANDLERS;
}

export async function deliverModuleAgentRunResults(opts: ModuleAgentRunSweepOptions = {}): Promise<ModuleAgentRunSweepResult> {
    const now = opts.now ?? new Date();
    const handlers = opts.handlers ?? MODULE_AGENT_RUN_HANDLERS;
    const ofTenant = opts.tenantId ? { tenantId: opts.tenantId } : {};
    const due = await runInGlobalContext((db) =>
        db.moduleAgentRun.findMany({
            where: { closedAt: null, nextAttemptAt: { lte: now }, ...ofTenant },
            orderBy: [{ nextAttemptAt: 'asc' }, { id: 'asc' }],
            take: RESULT_SWEEP_BATCH,
            select: { id: true, tenantId: true, tenant: { select: { slug: true } } },
        }),
    );
    const tally = { delivered: 0, retrying: 0, closedUnheard: 0 };
    for (const row of due) {
        let outcome: SweepOutcome;
        try {
            const sys = await buildTenantSystemJobContext({
                tenantId: row.tenantId,
                tenantSlug: row.tenant.slug,
                job: 'module-agent-run-results',
                discriminator: row.id,
            });
            // The time of this row's turn, not of the sweep's start: a lease
            // counted from before a slow handler would be over too early.
            outcome = await deliverOne(sys, row.id, opts.now ?? new Date(), handlers);
        } catch (err) {
            // The row keeps its lease, and the next sweep after it tries again.
            const error = failureCode(err);
            logger.error('module agent run: a result could not be processed', {
                component: 'module-agent-runs',
                tenantId: row.tenantId,
                requestId: row.id,
                error,
            });
            outcome = 'SKIPPED';
        }
        if (outcome === 'DELIVERED') tally.delivered++;
        else if (outcome === 'RETRYING') tally.retrying++;
        else if (outcome !== 'SKIPPED') tally.closedUnheard++;
    }
    return { due: due.length, ...tally, deleted: await deleteOldRequests(now, ofTenant) };
}

async function deliverOne(
    sys: RequestContext,
    id: string,
    now: Date,
    handlers: typeof MODULE_AGENT_RUN_HANDLERS,
): Promise<SweepOutcome> {
    const { tenantId } = sys;
    // 1. The claim.
    const row = await runInTenantContext(sys, async (db) => {
        const claimed = await db.moduleAgentRun.updateMany({
            where: { id, tenantId, closedAt: null, nextAttemptAt: { lte: now } },
            data: { attempts: { increment: 1 }, nextAttemptAt: new Date(now.getTime() + RESULT_CLAIM_LEASE_MS) },
        });
        if (claimed.count === 0) return null;
        // 2. No run by now: it ends here. The claim holds the row, so a call that
        // is starting the run this moment finds the request ended and starts none.
        await db.moduleAgentRun.updateMany({ where: { id, tenantId, runId: null, runEndedAt: null }, data: { runEndedAt: now } });
        return db.moduleAgentRun.findFirst({
            where: { id, tenantId },
            select: { module: true, subjectId: true, agentId: true, asUserId: true, runId: true, attempts: true },
        });
    });
    if (row === null) return 'SKIPPED';
    const settle = (as: Closed, outcome: ModuleRunOutcome | null) => close(sys, id, row.module, now, as, outcome);

    // 3. A module the workspace no longer holds hears nothing about it. One that may
    // only be read for now can act on nothing, so its result waits: it was not tried.
    if (!sys.heldModules?.includes(row.module)) {
        if (!(await readModuleAccessById(tenantId)).readOnly.includes(row.module)) return settle('MODULE_GONE', null);
        await runInTenantContext(sys, (db) =>
            db.moduleAgentRun.updateMany({
                where: { id, tenantId, closedAt: null },
                data: { attempts: { decrement: 1 }, nextAttemptAt: new Date(now.getTime() + RESULT_READ_ONLY_WAIT_MS) },
            }),
        );
        return 'SKIPPED';
    }

    const handler = handlers[row.module];
    if (handler === null || row.attempts > RESULT_MAX_ATTEMPTS) {
        // No handler: a request no build should have written. Too many claims
        // with no answer recorded: the handler takes the process down with it.
        logger.error('module agent run: result given up', {
            component: 'module-agent-runs', tenantId, requestId: id, module: row.module, runId: row.runId, attempts: row.attempts,
            reason: handler === null ? 'NO_HANDLER' : 'NEVER_RETURNED',
        });
        return settle('GAVE_UP', null);
    }

    let outcome: ModuleRunOutcome | null = null;
    try {
        // 4 and 5.
        const result = await resultOf(sys, id, row);
        outcome = result.outcome;
        await handler.settled(sys, result);
    } catch (err) {
        const last = row.attempts >= RESULT_MAX_ATTEMPTS;
        const error = failureCode(err);
        if (last) {
            logger.error('module agent run: result given up', {
                component: 'module-agent-runs', tenantId, requestId: id, module: row.module, runId: row.runId, attempts: row.attempts,
                reason: 'HANDLER_KEPT_FAILING', error,
            });
            return settle('GAVE_UP', outcome);
        }
        logger.warn('module agent run: the module did not take the result', {
            component: 'module-agent-runs', tenantId, requestId: id, module: row.module, runId: row.runId, attempts: row.attempts, error,
        });
        await runInTenantContext(sys, (db) =>
            db.moduleAgentRun.updateMany({
                where: { id, tenantId, closedAt: null },
                data: { nextAttemptAt: new Date(now.getTime() + RESULT_BACKOFF_MS[row.attempts - 1]!) },
            }),
        );
        recordModuleAgentRunResult({ delivery: 'RETRYING', module: row.module, outcome: outcome ?? 'NONE' });
        return 'RETRYING';
    }
    return settle('DELIVERED', outcome);
}

async function close(
    sys: RequestContext,
    id: string,
    module: string,
    now: Date,
    as: Closed,
    outcome: ModuleRunOutcome | null,
): Promise<SweepOutcome> {
    const done = await runInTenantContext(sys, (db) =>
        db.moduleAgentRun.updateMany({
            where: { id, tenantId: sys.tenantId, closedAt: null },
            data: { closedAt: now, closedAs: as, nextAttemptAt: null, ...(as === 'DELIVERED' ? { deliveredAt: now } : {}) },
        }),
    );
    if (done.count === 0) return 'SKIPPED';
    recordModuleAgentRunResult({ delivery: as, module, outcome: outcome ?? 'NONE' });
    return as;
}

type Request = { module: 'CRM' | 'ERP' | 'PM'; subjectId: string; agentId: string; asUserId: string; runId: string | null };

async function resultOf(sys: RequestContext, id: string, row: Request): Promise<ModuleRunResult> {
    const { subjectId, agentId, asUserId, runId, module } = row;
    const told = { id, subjectId, agentId, asUserId, runId };
    if (runId === null) return { ...told, outcome: 'FAILED', text: null, proposals: [] };

    const { run, proposals, elsewhere } = await runInTenantContext(sys, async (db) => ({
        run: await db.workflowRun.findFirst({ where: { id: runId, tenantId: sys.tenantId }, select: { status: true, errorMessage: true } }),
        // Whatever the run came to: what it queued before it was stopped or
        // failed still waits for a person.
        proposals: await db.agentProposal.findMany({
            where: { tenantId: sys.tenantId, runId },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            select: { id: true, rationale: true, status: true },
            take: PROPOSALS_MAX,
        }),
        elsewhere: (await runsWithPersonalDataBeyond(db, sys.tenantId, [runId], module)).has(runId),
    }));
    const ended =
        run?.status === 'COMPLETED'
            ? await scannedAnswer(sys, elsewhere, await settledRunAnswerText(sys, runId))
            : { outcome: endedWithoutAnAnswer(run), text: null };
    return {
        ...told,
        ...ended,
        // A reason is the agent's prose like the answer, and may repeat what the
        // answer may not. It was scanned as a tool's argument when it was written.
        proposals: proposals.map((p) => ({ id: p.id, rationale: elsewhere ? null : p.rationale, automatic: p.status === 'AUTOMATIC' })),
    };
}

/**
 * The one path from a run's answer to a module: through the egress scan, and
 * not at all when the run read a person's own data outside that module, whose
 * page shows the answer to more people than that data is for.
 */
async function scannedAnswer(
    sys: RequestContext,
    readElsewhere: boolean,
    text: string | null,
): Promise<{ outcome: ModuleRunOutcome; text: string | null }> {
    if (!text) return { outcome: 'NO_ANSWER', text: null };
    if (readElsewhere) return { outcome: 'WITHHELD', text: null };
    const outcome = await guardEgress(sys, text, { source: 'module-agent-run:answer' });
    if (outcome.blocked || outcome.reviewRequired) return { outcome: 'WITHHELD', text: null };
    return { outcome: 'ANSWERED', text };
}

/**
 * STOPPED is somebody's decision: Abort on the runs page or through the module,
 * the module's own job, or a kill switch (`haltRunAtKill` writes the engine's
 * name and `_run_agent_killed`). At the guard (`haltRunAtGuard`) the engine
 * stops itself: WITHHELD, because "it failed" would send people looking for a
 * fault. One that reached a cap or the budget, broke, or found no tool
 * (EMPTY_CATALOGUE) FAILED.
 */
function endedWithoutAnAnswer(run: { status: string; errorMessage: string | null } | null): ModuleRunOutcome {
    if (run?.status !== 'ABORTED') return 'FAILED';
    const why = run.errorMessage ?? '';
    if (stoppedAtGuard(why)) return 'WITHHELD';
    return why === OPERATOR_ABORT_MESSAGE || why === MODULE_STOP_MESSAGE || /^[a-z_]+_run_agent_killed:/.test(why) ? 'STOPPED' : 'FAILED';
}

/** Delete requests closed longer ago than they are kept, a bounded batch per sweep. */
async function deleteOldRequests(now: Date, ofTenant: { tenantId?: string }): Promise<number> {
    const before = new Date(now.getTime() - MODULE_AGENT_RUN_RETENTION_DAYS * 86_400_000);
    return runInGlobalContext(async (db) => {
        const old = await db.moduleAgentRun.findMany({
            where: { closedAt: { lt: before }, ...ofTenant },
            select: { id: true },
            take: DELETE_BATCH,
        });
        if (old.length === 0) return 0;
        const gone = await db.moduleAgentRun.deleteMany({ where: { id: { in: old.map((r) => r.id) }, closedAt: { lt: before } } });
        return gone.count;
    });
}
