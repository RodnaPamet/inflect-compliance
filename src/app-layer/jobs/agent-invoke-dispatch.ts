/**
 * Agent-invoke dispatch (#3471) — the other side of the `INVOKE_AGENT` action.
 *
 * The executor enqueues; this starts the run. The split is the same one
 * `subflow-dispatcher` makes and for the same reason: a rule's action should
 * return promptly, and a run that may last an hour belongs on the worker that
 * already has the shutdown drain.
 *
 * ── EVERY REFUSAL NAMES ITS OWN CAUSE (finding F7) ──────────────────────────
 *
 * The plan asks that only an ACTIVE, scored, un-killed, un-breaker-latched
 * agent may be invoked, "refused server-side, not only hidden in the picker".
 *
 * The audit found that the unscored case currently surfaces elsewhere as an
 * autonomy ceiling of −1 rather than as a named denial, so an operator reading
 * it sees a mis-set ceiling rather than an agent nobody has risk-assessed. A
 * refusal here must therefore say which term failed, in its own words, rather
 * than relaying a number computed for a different purpose.
 *
 * ── REFUSE, DO NOT THROW ────────────────────────────────────────────────────
 *
 * A rule naming a suspended agent is a misconfigured rule, not an
 * infrastructure fault. Throwing would put the job into retry and turn one bad
 * rule into sustained queue pressure — the argument `subflow-dispatcher` makes
 * about its own depth cap.
 *
 * ── A FULL WORKSPACE IS NO REFUSAL, FOR A WHILE ─────────────────────────────
 *
 * A workspace may have only so many runs at once, two where nobody set a number
 * (launch gate H7). A rule set off by five events in a minute asks for five, and
 * nobody stands there to ask again for the other three. So the job goes back in
 * the queue, asks less and less often, and is refused by name after six hours.
 *
 * Every ask is a job taken from the queue, and those are bounded per minute for
 * every workspace together. So a run asks the less often the more of its own
 * workspace's wait in front of it: five hundred that an import set off ask seven
 * times a minute between them, and not thirty.
 */
import { runJob } from '@/lib/observability/job-runner';
import { recordAgentInvokeDepth } from '@/lib/observability/metrics';
import { prisma } from '@/lib/prisma';
import { logger } from '@/lib/observability/logger';
import { resolveTenantContext } from '@/lib/tenant-context';
import { AppError, ForbiddenError } from '@/lib/errors/types';
import { resolveKillState } from '@/lib/agentic/kill-switch';
import { readBreakerLatch } from '@/lib/agentic/circuit-breaker-store';
import type { RequestContext } from '@/app-layer/types';
import type { JobRunResult, AgentInvokeDispatchPayload } from './types';

/**
 * The trigger event's TYPED fields, projected by the mapping the rule declares.
 *
 * Never free text. A mapping names which event field feeds which input key, so
 * what reaches prompt assembly is bounded by the event's shape rather than by
 * what someone typed into a rule — and whatever does arrive is injection-scanned
 * at the door by `startWorkflowRun` (#3468), which is why that had to land
 * first.
 */
function projectInput(payload: AgentInvokeDispatchPayload): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [inputKey, eventField] of Object.entries(payload.inputMapping)) {
        if (Object.prototype.hasOwnProperty.call(payload.data, eventField)) {
            out[inputKey] = payload.data[eventField];
        }
    }
    return out;
}

/**
 * Recursion cap, mirroring `MAX_SUBFLOW_DEPTH`.
 *
 * An agent run can emit events; an event can fire a rule; a rule can invoke an
 * agent. That is a cycle with a model in it, which is more expensive per lap
 * than a sub-flow cycle and no less likely.
 *
 * THE CAP BOUNDS ONLY THE DEPTH A PAYLOAD CARRIES (#5305). `invokeAgent` reads
 * `__agentInvokeDepth` off the triggering event, but nothing writes it: a run
 * does not record its depth and the events its effects cause carry none, so
 * every invoke arrives at depth 1 and this refusal cannot trip through a real
 * cycle. See the RECURSION note on `invokeAgent` in `action-executor.ts`.
 */
export const MAX_AGENT_INVOKE_DEPTH = 5;

export type { AgentInvokeDispatchPayload } from './types';

/** Why an invoke was refused. Each value is a DIFFERENT operator action. */
export type AgentInvokeRefusal =
    | 'depth_exceeded'
    | 'rule_has_no_owner'
    | 'rule_owner_not_member'
    | 'agent_not_found'
    | 'agent_not_active'
    | 'agent_unscored'
    | 'agent_kill_switched'
    | 'agent_breaker_latched'
    | 'agent_runs_full';

/** How long a rule's run waits for its turn in a workspace that has as many as it may. */
const LONGEST_WAIT_MS = 6 * 3_600_000;
const FIRST_WAIT_MS = 60_000;
/** However long it has waited, one that nobody stands before asks this often. */
const ASK_AT_LEAST_EVERY_MS = 15 * 60_000;
/** One that is this late to ask again no longer counts among those that wait: it ended meanwhile, or another worker has it. */
const LATE_MS = 5 * 60_000;

/** What passes when a run of the workspace ends: its places are taken, or its open runs may use what is left of its budget. */
const PASSES: ReadonlySet<unknown> = new Set(['AGENT_RUN_CAP_REACHED', 'MONTHLY_TOKEN_BUDGET_HELD']);
const isFull = (err: unknown): boolean => err instanceof AppError && PASSES.has((err.details as { reason?: unknown } | undefined)?.reason);

/** This process's own count, as the places of `./agent-run-places.ts` are: by workspace, the runs that wait and until when each is believed. */
const waiting = new Map<string, Map<string, { since: number; expectedBy: number }>>();

/** What makes a waiting run the one that asked before: its rule's execution, what it starts, and since when it waits. */
const waiterOf = ({ parentExecutionId, agentId, workflowKey }: AgentInvokeDispatchPayload, since: number) => `${parentExecutionId}:${agentId}:${workflowKey}:${since}`;

/**
 * The more stand before one, the less often it asks, yet once an hour at least: those before it may be gone by then.
 * Those far behind ask at different minutes of a half hour, so that many that came together do not ask together.
 */
const askedAfterMinutes = (before: number): number => (before < 60 ? 1 + before : 31 + (before % 30));

/** How long before it asks again, and the last time at the end of its six hours. */
function waitInTurn(payload: AgentInvokeDispatchPayload, since: number, now: number): number {
    const row = waiting.get(payload.tenantId) ?? new Map<string, { since: number; expectedBy: number }>();
    waiting.set(payload.tenantId, row);
    for (const [id, one] of row) if (one.expectedBy < now) row.delete(id);
    const me = waiterOf(payload, since);
    const before = [...row].filter(([id, one]) => id !== me && one.since < since).length;
    const waited = now - since;
    const often = Math.min(Math.max(waited, FIRST_WAIT_MS), ASK_AT_LEAST_EVERY_MS);
    const waitMs = Math.min(Math.max(often, 60_000 * askedAfterMinutes(before)), LONGEST_WAIT_MS - waited);
    row.set(me, { since, expectedBy: now + waitMs + LATE_MS });
    return waitMs;
}

/** It started, or waits no more. One that never waited stands nowhere. */
function leaveTheLine(payload: AgentInvokeDispatchPayload): void {
    const row = waiting.get(payload.tenantId);
    if (!row || payload.waitingSince === undefined) return;
    row.delete(waiterOf(payload, payload.waitingSince));
    if (row.size === 0) waiting.delete(payload.tenantId);
}

export async function runAgentInvokeDispatch(
    payload: AgentInvokeDispatchPayload,
): Promise<{ result: JobRunResult; runId: string | null; refusal: AgentInvokeRefusal | null }> {
    let refusal: AgentInvokeRefusal | null = null;
    const out = await runJob('agent-invoke-dispatch', async () => {
        const startedAt = new Date().toISOString();
        const startMs = performance.now();
        const { tenantId, agentId, workflowKey } = payload;
        const depth = payload.depth ?? 1;
        // BEFORE the cap check (#5716). Counting after it would censor the
        // distribution at the cap: the data could then only ever say that
        // nothing exceeded the ceiling, never that the ceiling is too low, and
        // a depth above it is precisely the sample worth having.
        // Once for each invoke: one that asks again was counted when it arrived.
        if (payload.waitingSince === undefined) recordAgentInvokeDepth({ depth });

        /**
         * The job's own result row, built the way `subflow-dispatcher` builds
         * its own: a refusal is a SUCCESSFUL run that actioned nothing, not a
         * failure. `itemsSkipped` is what separates the two in the job log.
         */
        const done = (summary: string, dispatched = false): JobRunResult => ({
            jobName: 'agent-invoke-dispatch',
            jobRunId: crypto.randomUUID(),
            success: true,
            startedAt,
            completedAt: new Date().toISOString(),
            durationMs: Math.round(performance.now() - startMs),
            itemsScanned: 1,
            itemsActioned: dispatched ? 1 : 0,
            itemsSkipped: dispatched ? 0 : 1,
            details: { agentId, workflowKey, depth, dispatched, summary },
        });

        /**
         * ONE sink for every refusal, and the cause is a field rather than a
         * message.
         *
         * Written as a single call deliberately. Six branches each with their
         * own `logger.warn` is six places an operator has to grep and six
         * places a field can go missing; it is also six sink calls for
         * `no-raw-prompt-logging` to walk, each contributing holes for the
         * same three identifiers. `refusal` is a closed union, so the cause
         * stays machine-readable with none of that duplication.
         */
        const refuse = (why: AgentInvokeRefusal, detail?: string) => {
            refusal = why;
            logger.warn('agent-invoke: refused', {
                component: 'automation', tenantId, agentId, refusal: why, depth,
            });
            return { result: done(`Refused: ${detail ?? why}`), runId: null };
        };

        if (depth > MAX_AGENT_INVOKE_DEPTH) {
            return refuse(
                'depth_exceeded',
                `depth_exceeded (${depth} > ${MAX_AGENT_INVOKE_DEPTH})`,
            );
        }

        const agent = await prisma.registeredAgent.findFirst({
            where: { id: agentId, tenantId },
            select: { id: true, status: true, riskTier: true },
        });

        // Each branch names ITS OWN cause. Collapsing them into one
        // "agent unavailable" would hand an operator a message that does not
        // say whether to re-activate, risk-assess, or lift a kill switch.
        if (!agent) return refuse('agent_not_found');
        if (agent.status !== 'ACTIVE') return refuse('agent_not_active');
        if (agent.riskTier === null) return refuse('agent_unscored');

        if (!payload.ownerUserId) return refuse('rule_has_no_owner');

        /**
         * THE TWO RUNTIME STOPS, ASKED BEFORE THE RUN ROW EXISTS.
         *
         * `flue/execute.ts` already asks `resolveKillState` when a turn is
         * taken, so a killed agent cannot act either way. Asking here as well
         * is not redundancy for its own sake: without it an automation that
         * fires hourly mints a run per hour that can only ever refuse, and the
         * operator reading the register sees a queue of started runs rather
         * than a switch somebody engaged. The refusal is also the only place
         * the CAUSE reaches the rule's own log line.
         *
         * The breaker is the stop `execute.ts` does NOT make — `readBreakerLatch`
         * had no caller outside its own store. `OPEN` is the tripped state
         * (`latchOnGuardBlock` moves `CLOSED` -> `OPEN`); `null` is an agent the
         * breaker has never observed, which that function's docstring is
         * explicit is not a refusal.
         */
        const kill = await resolveKillState(tenantId, agentId);
        if (kill) return refuse('agent_kill_switched', `agent_kill_switched (${kill.scope})`);

        const latch = await readBreakerLatch(tenantId, agentId);
        if (latch?.state === 'OPEN') return refuse('agent_breaker_latched');

        // THE OWNER'S AUTHORITY, AND THE JOB'S ATTRIBUTION. Two separate facts
        // that `RequestContext` deliberately keeps apart: `resolveTenantContext`
        // supplies the permissions the rule's author actually holds TODAY — so a
        // rule outliving its author's role narrows with it rather than keeping a
        // snapshot — while `actorType: 'JOB'` keeps the audit trail honest. The
        // types.ts docblock is explicit that satisfying `userId` with a person
        // while writing `USER` rows made the trail "claim a person did something
        // no person did".
        //
        // An author who has since been deactivated or removed is a rule that
        // outlived its owner — a misconfiguration, so it REFUSES rather than
        // throws (#5307). `resolveTenantContext` signals exactly that case with
        // a ForbiddenError; anything else (a database fault, a removed tenant)
        // still throws, because those are what the queue's retry is for.
        let tenant: Awaited<ReturnType<typeof resolveTenantContext>>;
        try {
            tenant = await resolveTenantContext({ tenantId }, payload.ownerUserId);
        } catch (err) {
            if (err instanceof ForbiddenError) return refuse('rule_owner_not_member');
            throw err;
        }
        const ctx: RequestContext = {
            requestId: `agent-invoke-${agentId}`,
            userId: payload.ownerUserId,
            actorType: 'JOB',
            tenantId,
            tenantSlug: tenant.tenant.slug,
            role: tenant.role,
            permissions: tenant.permissions,
            appPermissions: tenant.appPermissions,
            agentId,
            // WHAT MAKES THE CAP ABLE TO TRIP (#5716). The depth is checked
            // above and was then dropped; carried on the context, the bus
            // stamps it onto every event this run's effects emit, so the next
            // lap of an agent -> rule -> agent cycle arrives at depth+1 instead
            // of at 1.
            agentInvokeDepth: depth,
        };

        const { startWorkflowRun } = await import('@/app-layer/usecases/workflow-runs');
        // A RULE FOLLOWS ITS PROFILE'S VERSION IN FORCE (langflow 5.3, owner
        // decision 2026-12-11). The rule names the profile; the run is started
        // under the run key of the version approved now, and records it. A
        // registered workflow key passes through unchanged.
        const { profileRunKeyInForce } = await import('@/app-layer/usecases/agent-profile-runs');
        const runKey = await profileRunKeyInForce(ctx, workflowKey);
        // THE CAUSE REACHES THE ROW (#3537). `parentExecutionId` has been in
        // this payload since #3471 — copied from `subflow-dispatcher`, which
        // carries it for exactly this purpose — and was read by nothing, so the
        // lineage lived in the queue and vanished when the job completed.
        let started: Awaited<ReturnType<typeof startWorkflowRun>>;
        try {
            started = await startWorkflowRun(ctx, runKey, projectInput(payload), {
                parentExecutionId: payload.parentExecutionId,
                // An `INVOKE_AGENT` rule is the AUTOMATION trigger (#5367): a profile
                // key runs from here only when its version allows it. Ignored for a
                // registered workflow key.
                profileTrigger: 'AUTOMATION',
            });
        } catch (err) {
            const now = Date.now();
            const waitingSince = payload.waitingSince ?? now;
            const waits = isFull(err) && now - waitingSince < LONGEST_WAIT_MS;
            if (!waits) leaveTheLine(payload);
            if (!isFull(err)) throw err;
            if (!waits) return refuse('agent_runs_full');
            const result = {
                ...done('Waits: agent_runs_full'),
                putBackMs: waitInTurn(payload, waitingSince, now),
                putBackWith: { waitingSince },
            };
            logger.info('agent-invoke: the workspace has as many runs as it may, the rule waits', {
                component: 'automation', tenantId: payload.tenantId, agentId: payload.agentId, waitMs: result.putBackMs,
            });
            return { result, runId: null };
        }
        leaveTheLine(payload);
        logger.info('agent-invoke: dispatched', {
            component: 'automation', tenantId, agentId, workflowKey, depth, runId: started.runId,
        });
        return {
            result: done(`Started ${runKey} for agent ${agentId}`, true),
            runId: started.runId,
        };
    });
    return { ...out, refusal };
}
