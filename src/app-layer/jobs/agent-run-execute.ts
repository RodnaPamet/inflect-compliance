/**
 * Execute an enqueued agent run — the worker half of the agentic engine.
 *
 * ── WHY THIS MODULE IS THIN ─────────────────────────────────────────────────
 *
 * Everything that decides anything lives in `executeQueuedWorkflowRun`: which
 * principal the run executes as, whether that principal may still act, where
 * to resume from, and which engine is permitted. This file is the adapter
 * between a BullMQ payload and that usecase, and keeping it that way is what
 * lets the decisions be tested without a queue.
 *
 * ── WHY IT DOES NOT THROW ON A REFUSED RUN ──────────────────────────────────
 *
 * A run that was already settled, or whose principal lost access, is not a job
 * that failed — it is a job that correctly declined to do anything. Throwing
 * would put it through the retry policy three times to reach the same answer,
 * and `removeOnFail` would then keep it as evidence of a problem that does not
 * exist. The usecase reports a `skipped` reason; this logs it and returns.
 *
 * A genuine infrastructure failure DOES throw, and should: that is the case
 * BullMQ's retry exists for, and the usecase resumes from the ledger rather
 * than restarting.
 *
 * ── A RUN WAITS FOR A PLACE ─────────────────────────────────────────────────
 *
 * Agent runs may hold only some of the worker's places (`agent-run-places.ts`).
 * One that finds none free is not executed and not failed: it says that it is
 * alive, so that the reaper does not take a waiting run for a dead one, and the
 * worker puts its job back. Its hour does not run meanwhile (`clockBase`).
 */
import { executeQueuedWorkflowRun } from '@/app-layer/usecases/workflow-runs';
import { noteRunWaits } from '@/lib/agentic/run-lease';
import { logger } from '@/lib/observability/logger';

import { leaveAgentRunQueue, takeAgentRunPlace } from './agent-run-places';
import type { AgentRunExecutePayload } from './types';

export interface AgentRunExecuteResult {
    /** Set when the run was correctly declined; absent when it executed. */
    skipped?: string;
    /** The terminal status, when it executed. */
    status?: string;
    stepFailures?: number;
    /** Set when no place was free: ask again after `ms`, with this clock. */
    wait?: { ms: number; clockBase?: number };
}

export async function runAgentRunExecute(
    payload: AgentRunExecutePayload,
): Promise<AgentRunExecuteResult> {
    const { tenantId, runId, clockBase, segment, pausedAt } = payload;
    const run = `${tenantId}:${runId}`;
    const turn = takeAgentRunPlace(run, segment);
    if ('waitMs' in turn) return waitForPlace(payload, turn, run);

    let outcome: Awaited<ReturnType<typeof executeQueuedWorkflowRun>>;
    try {
        outcome = await executeQueuedWorkflowRun(tenantId, runId, { clockBase, segment, pausedAt });
    } finally {
        turn.release();
    }

    if ('skipped' in outcome) {
        // INFO, not warn. Every one of these is a correct refusal — an
        // already-settled run, a missing definition, a revoked principal — and
        // a warn would train an operator to ignore the channel that also
        // carries the real ones.
        logger.info('agent-run-execute: nothing to do', {
            component: 'agentic',
            tenantId,
            runId,
            reason: outcome.skipped,
        });
        return { skipped: outcome.skipped };
    }

    logger.info('agent-run-execute: run settled', {
        component: 'agentic',
        tenantId,
        runId,
        status: outcome.status,
        stepFailures: outcome.stepFailures,
    });
    return { status: outcome.status, stepFailures: outcome.stepFailures };
}

async function waitForPlace(payload: AgentRunExecutePayload, turn: { waitMs: number }, run: string): Promise<AgentRunExecuteResult> {
    if (!(await noteRunWaits(payload.tenantId, payload.runId))) {
        // Stopped, or settled, while it waited: nothing is left to wait for.
        leaveAgentRunQueue(run);
        return { skipped: 'NOT_RUNNING' };
    }
    logger.info('agent-run-execute: no place is free, the run waits', { component: 'agentic', tenantId: payload.tenantId, runId: payload.runId, waitMs: turn.waitMs });
    // Only this wait is added, never a fresh hour: a run that already worked keeps
    // what it used. A job of a build that named no segment has no clock to move.
    const base = payload.clockBase ?? payload.segment;
    return { wait: { ms: turn.waitMs, ...(base === undefined ? {} : { clockBase: base + turn.waitMs }) } };
}
