import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { appendAuditEntry } from '@/lib/audit';
import { recordAgentGuardBlock } from '@/lib/observability/metrics';
import type { RunCapHalt } from '@/lib/agentic/run-caps';
import { recordAgentRunCapHalt } from '@/lib/observability/metrics';
import { runLeaseLost } from '@/lib/agentic/run-lease';

/**
 * HOW A RUN ROW IS SETTLED — shared by every driver.
 *
 * Extracted from `static-driver.ts` for the same reason `recordStep` was: a
 * second engine is coming, and "how a run reaches a terminal state" is not a
 * property of one engine. A driver that settled runs its own way would not
 * merely duplicate this — it would decide, separately, whether a stopped run
 * gets a `WORKFLOW_RUN_FAILED` audit row, and the two answers would drift.
 *
 * The import specifier is `@/lib/db/rls-middleware` rather than the
 * `@/lib/db-context` re-export, deliberately: several unit suites partially
 * mock that module as `{ runInTenantContext }`, and reaching the same function
 * through a different module makes those mocks miss. That cost a green suite
 * once already, on a change that moved no logic.
 */
export async function updateRun(
    ctx: RequestContext,
    runId: string,
    data: Record<string, unknown>,
): Promise<boolean> {
    // A WRITE THAT SETTLES NEVER LANDS ON AN OPERATOR'S ABORT (#5366).
    //
    // `abortWorkflowRun` writes ABORTED while the engine is still running, and
    // every engine settles through here. Unconditional, the engine's COMPLETED
    // or FAILED replaced the operator's stop: the run read as if nobody had
    // pressed it. So a write that carries `status` matches only a row that is
    // not ABORTED. Nothing legitimate writes a status onto an ABORTED row: it
    // is terminal, `abortWorkflowRun` refuses a second abort, and resume
    // refuses everything but AWAITING_APPROVAL and PAUSED (and does not write
    // through here).
    //
    // A write with no `status` — the running token and step counts — still
    // lands: the tokens were spent, and the operator's status, reason and
    // `completedAt` are untouched by it.
    const settles = Object.prototype.hasOwnProperty.call(data, 'status');
    // AND NO WRITE AT ALL LANDS FOR A WORKER THAT LOST THE RUN (#5854). A
    // context holding a run lease writes only while the row still names its
    // token: another worker claimed the run after this one's lease lapsed, or
    // the SIGTERM drain paused it, and either way the row is somebody else's.
    // A context with no lease (every inline run) adds no condition.
    const leased = ctx.runLeaseToken !== undefined ? { leaseHolder: ctx.runLeaseToken } : {};
    try {
        await runInTenantContext(ctx, (db) =>
            db.workflowRun.update({
                where: settles ? { id: runId, status: { not: 'ABORTED' }, ...leased } : { id: runId, ...leased },
                data: data as never,
                // An `update` RETURNS the row, and Prisma maps every scalar it
                // returns — so a run stamped with an engine this build does not
                // know (#4241) made this write throw after the statement ran,
                // rolled the transaction back, and left the run unsettleable:
                // `failRun` could not fail it. `omit` rather than `select: {
                // id: true }` because the audit extension's `after` snapshot is
                // read off this result, and narrowing it would empty that
                // snapshot.
                omit: { driver: true },
            }),
        );
        return true;
    } catch (err) {
        // No row matched (P2025). Whether that is the abort or a run that is
        // not there is a question for the row, not for the error's shape: only
        // a row that IS aborted makes this a no-op. Anything else still throws.
        if (ctx.runLeaseToken !== undefined || settles) {
            const row = await readRunSettlementState(ctx, runId);
            if (settles && row?.status === 'ABORTED') return false;
            // The lease is gone: this worker writes nothing more, and that is
            // not an error. The run is the new holder's (or a paused run's).
            if (row && runLeaseLost(ctx, row)) return false;
        }
        throw err;
    }
}

/**
 * What an operator's Abort writes as the run's reason (#5366).
 *
 * Written by `abortWorkflowRun` alone, and never overwritten: `updateRun`
 * lands no settlement on an ABORTED row. So it is how the one seam every
 * engine's settlement passes through tells an operator's stop from an engine's
 * own ABORTED (a kill, a guard block), which carry their own reasons. The two
 * differ in what becomes of the run's unreviewed model calls: a person refused
 * them, or nobody reviewed them.
 */
export const OPERATOR_ABORT_MESSAGE = 'run_aborted_by_operator: an operator stopped this run.';

/**
 * What a module's own job writes when it stops a run nobody waits for any more
 * (Islestone module 6.3c: the work item was closed while its agent worked).
 *
 * Apart from the operator's, because no person refused what the run decided:
 * its model calls are stamped "no human review", as a finished run's are, and
 * never REJECTED. A person's stop through a module writes the operator's.
 */
export const MODULE_STOP_MESSAGE = 'run_stopped_by_module: the record this run worked on no longer needs it.';

/** The two columns a settlement reads back: the status and its reason. `null` when there is no row. */
export async function readRunSettlementState(
    ctx: RequestContext,
    runId: string,
): Promise<{ status: string; errorMessage: string | null; leaseHolder: string | null } | null> {
    return runInTenantContext(ctx, (db) =>
        db.workflowRun.findFirst({
            where: { id: runId, tenantId: ctx.tenantId },
            select: { status: true, errorMessage: true, leaseHolder: true },
        }),
    );
}

/**
 * Has somebody aborted this run while it runs? (#5366)
 *
 * Asked by the reasoning engines where they ask the kill switch — after every
 * model call and every tool call on the Tool Runner, before every model call
 * on Flue — so an operator's Abort stops the loop as a kill does, and the run
 * does not spend another call. ABORTED is enough: an engine writes its own
 * ABORTED only when it settles, after its loop has ended, so a running engine
 * that reads one is reading an operator's.
 *
 * A read that throws is not swallowed: a run whose status cannot be read is
 * stopped by the failure path, never carried on as though nobody had pressed
 * stop.
 */
export async function isRunAborted(ctx: RequestContext, runId: string): Promise<boolean> {
    const row = await readRunSettlementState(ctx, runId);
    // A RUN THIS WORKER NO LONGER HOLDS STOPS HERE TOO (#5854). The same
    // check, the same stop: another worker claimed it after this one's lease
    // lapsed, or the SIGTERM drain paused it, and the engine leaves the loop as
    // it leaves at an Abort. Its settlement then lands nowhere (`updateRun` is
    // fenced on the token) and `executeFrom` reports the lost lease, not an
    // ABORTED. A context with no lease reads exactly as before.
    return row?.status === 'ABORTED' || runLeaseLost(ctx, row);
}

/**
 * Settle a run FAILED with a message an operator reads.
 *
 * The audit row is `.catch`-swallowed on purpose and the run update is not:
 * the row is the thing that stops the run, and an audit backend having a bad
 * minute must not leave a run RUNNING forever. The reverse — updating the
 * trail but not the row — is the state that cannot be recovered from.
 */
export async function failRun(
    ctx: RequestContext,
    runId: string,
    message: string,
): Promise<string> {
    // An operator aborted the run first: their stop stands, and the trail
    // gains no failure for a run that did not settle here (#5366).
    if (!(await updateRun(ctx, runId, {
        status: 'FAILED',
        completedAt: new Date(),
        errorMessage: message,
    }))) return 'ABORTED';
    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: ctx.apiKeyId ? 'API_KEY' : 'USER',
        entity: 'WorkflowRun',
        entityId: runId,
        action: 'WORKFLOW_RUN_FAILED',
        requestId: ctx.requestId,
        detailsJson: { category: 'access', reason: message },
    }).catch(() => undefined);
    return 'FAILED';
}

/** Whether the content guard stopped a run, from the message `haltRunAtGuard` left on it, whichever way it settled. */
export const stoppedAtGuard = (errorMessage: string | null): boolean => /^[a-z_]+_run_guard_(?:blocked|flagged):/.test(errorMessage ?? '');

/**
 * Settle a run the CONTENT GUARD stopped, and say which way it stopped.
 *
 * ── WHY NOT `failRun` ───────────────────────────────────────────────────────
 *
 * The same argument `haltRunAtCap` makes below, for the same reason: `failRun`
 * says a step went wrong, and nothing went wrong here. The engine worked, the
 * model worked, and a control refused what was moving. Those are different
 * operator actions — read the verdict and the rule ids, versus debug a broken
 * workflow — and an `errorMessage` that reads like a tool error sends people to
 * the wrong one. Before this, a guard block left `flue_run_failed: <the throw's
 * message>`, which is the shape of a crash.
 *
 * ── TWO OUTCOMES, BECAUSE THE GUARD HAS TWO ─────────────────────────────────
 *
 *   QUARANTINED — blocked. There is nothing for a human to approve: the content
 *                 was refused and never moved. The run is ABORTED, and the step
 *                 ledger carries the verdict and the rule ids.
 *   FLAGGED     — `policy.ts` states this verdict's contract as "allow, but
 *                 force human review; NEVER auto-commit". AWAITING_APPROVAL is
 *                 the status that means precisely that, and `resumeWorkflowRun`
 *                 is how a human acts on it. Leaving a flagged run COMPLETED
 *                 was the gap: the guard ran, recorded its verdict, and the run
 *                 reported success — a control that reports itself working.
 *
 * ── NO NEW STATUS VALUE ─────────────────────────────────────────────────────
 *
 * Deliberately, and `haltRunAtCap` below carries the full argument: adding an
 * enum member is safe to WRITE under a rolling deploy and unsafe to READ,
 * because a container still on the old build cannot deserialise a status its
 * client does not know and takes the whole run list down for the rollout. Both
 * values used here already ship and are already read.
 *
 * `completedAt` is stamped on the ABORTED arm and NOT on the flagged one: a run
 * awaiting a human is not finished, and the reaper leaves AWAITING_APPROVAL
 * alone however old it is precisely because someone is expected to come back
 * to it.
 */
export async function haltRunAtGuard(
    ctx: RequestContext,
    runId: string,
    verdict: 'FLAGGED' | 'QUARANTINED',
    ruleIds: readonly string[],
    /**
     * The engine's name in the message, as `haltRunAtKill` takes it (#5372): a
     * Tool Runner run settled at the guard must not read as a Flue one.
     */
    enginePrefix: 'flue' | 'tool_runner' | 'managed_agents' = 'flue',
): Promise<string> {
    const blocked = verdict === 'QUARANTINED';
    const status = blocked ? 'ABORTED' : 'AWAITING_APPROVAL';
    // The rule ids, never the content that tripped them — the same rule the
    // adapter's `ReviewFlag` follows. What an operator needs is which rule
    // fired; the text that matched it is the thing the guard exists to contain.
    const message = blocked
        ? `${enginePrefix}_run_guard_blocked: the content guard refused this run's traffic (${ruleIds.join(', ') || 'no rule ids recorded'}). Nothing was committed.`
        : `${enginePrefix}_run_guard_flagged: the content guard requires human review before this run may continue (${ruleIds.join(', ') || 'no rule ids recorded'}).`;

    // An operator's abort stands, as in `failRun` (#5366).
    if (!(await updateRun(ctx, runId, {
        status,
        ...(blocked ? { completedAt: new Date() } : {}),
        errorMessage: message,
    }))) return 'ABORTED';
    // THE GUARD-BLOCK COUNTER (#3484), at the one place a block settles a run.
    // The verdict is a label rather than two counters: QUARANTINED (stopped,
    // nothing committed) and FLAGGED (parked for review) are different
    // operational problems — agents being blocked versus reviewers with a
    // queue — and one counter with a label lets a dashboard read either
    // without knowing both names.
    recordAgentGuardBlock({ verdict });
    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: ctx.apiKeyId ? 'API_KEY' : 'USER',
        entity: 'WorkflowRun',
        entityId: runId,
        action: blocked ? 'WORKFLOW_RUN_GUARD_BLOCKED' : 'WORKFLOW_RUN_GUARD_FLAGGED',
        requestId: ctx.requestId,
        detailsJson: { category: 'access', reason: message, verdict, ruleIds: [...ruleIds] },
    }).catch(() => undefined);
    return status;
}

/**
 * A cap that also latched on a run settled as KILLED, and which of the two the
 * engine observed first (#4230). The order is the engine's own observation, not
 * a comparison of clocks (#4209).
 */
export interface CapBesideKill {
    readonly halt: RunCapHalt;
    readonly observedFirst: 'CAP' | 'KILL';
}

/**
 * Settle a run stopped by a KILL SWITCH.
 *
 * ── WHY NOT `failRun` ───────────────────────────────────────────────────────
 *
 * The same argument `haltRunAtGuard` and `haltRunAtCap` make: `failRun` says a
 * step went wrong, and nothing went wrong here. An operator engaged a switch
 * and the engine obeyed it. Those are different operator actions — debug the
 * workflow, versus decide whether the switch should still be engaged.
 *
 * ABORTED rather than a new status, for the reason `haltRunAtCap` records at
 * length: adding an enum value is safe to WRITE under a rolling deploy and
 * unsafe to READ, because a container on the old build cannot deserialise a
 * status its client does not know. ABORTED already exists and already means
 * "a control stopped this", which is exactly what happened.
 *
 * The message names the SCOPE and who can lift it. It deliberately does not
 * echo the reason text an administrator typed: that is tenant content, and the
 * thing being told about the refusal is the thing that was just stopped — the
 * same rule `assertNotKilled` follows at the tool boundary.
 *
 * ── A RUN THAT WAS ALSO CAPPED (#4230) ──────────────────────────────────────
 *
 * The status and the reason name the kill: an operator who pressed stop looks
 * for that act in the record. The cap is not dropped. `alsoCapped` counts the
 * same metric `haltRunAtCap` counts and puts the cap's fields on this row, so
 * a run settled as killed still shows the ceiling that fired. `observedFirst`
 * says which of the two this process saw first (#4209). Every cap key is
 * present and `null` on a kill with no cap, so "no cap latched" is a value a
 * reader can see rather than an absent key.
 */
export async function haltRunAtKill(
    ctx: RequestContext,
    runId: string,
    kill: { scope: string; switchId: string; engagedAt: Date },
    reason: string,
    alsoCapped: CapBesideKill | null = null,
    /** The engine's name in the message, so a run's error names the engine that walked it. */
    enginePrefix: 'flue' | 'tool_runner' | 'managed_agents' = 'flue',
): Promise<string> {
    const message = `${enginePrefix}_run_agent_killed: ${reason}`;
    if (alsoCapped) {
        recordAgentRunCapHalt({ cap: alsoCapped.halt.kind, source: alsoCapped.halt.source });
    }
    // An operator's abort stands, as in `failRun` (#5366).
    if (!(await updateRun(ctx, runId, {
        status: 'ABORTED',
        completedAt: new Date(),
        errorMessage: message,
    }))) return 'ABORTED';
    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: ctx.apiKeyId ? 'API_KEY' : 'USER',
        entity: 'WorkflowRun',
        entityId: runId,
        action: 'WORKFLOW_RUN_AGENT_KILLED',
        requestId: ctx.requestId,
        detailsJson: {
            category: 'access',
            reason: message,
            killScope: kill.scope,
            killSwitchId: kill.switchId,
            killEngagedAt: kill.engagedAt.toISOString(),
            escalate: true,
            // Named at the sink, never spread, as on `WORKFLOW_RUN_CAP_HALTED`.
            cap: alsoCapped?.halt.kind ?? null,
            capSource: alsoCapped?.halt.source ?? null,
            capLimit: alsoCapped?.halt.limit ?? null,
            capUsed: alsoCapped?.halt.used ?? null,
            observedFirst: alsoCapped?.observedFirst ?? null,
        },
    }).catch(() => undefined);
    return 'ABORTED';
}

/**
 * Mark a run HALTED AT A CAP, and record WHICH cap and how much work is left.
 *
 * Separate from `failRun` on purpose, and the separation is the requirement
 * rather than tidiness. `failRun` says a step went wrong; this says nothing
 * went wrong at all — the run was working exactly as designed and was stopped
 * because it reached a ceiling somebody set. Those are different operator
 * actions (debug the workflow vs. decide whether the ceiling is right), and an
 * `errorMessage` that reads like a tool error sends people to the first one.
 *
 * `stepsNotRun` is the part that makes this a halt rather than a trim. Without
 * it a halted run is indistinguishable from a completed one to anything reading
 * the row: same `FAILED` status a broken step leaves, same absent tail. With
 * it, the remaining work is a recorded number in a hash-chained row that is
 * never deleted — visibly not-done rather than quietly gone.
 *
 * ── AND WHY IT IS NULLABLE (#3602) ──────────────────────────────────────────
 *
 * `null` means THE REMAINDER WAS NEVER ENUMERABLE, which is the truth for a
 * model-driven run and a different statement from `0`. The static engine walks
 * a declared array, so `def.steps.length - seq` is exactly the work it will not
 * now do. Flue is handed that array as a SPECIFICATION and decides its own
 * calls, so the same subtraction mixes two scales and produces a number that is
 * wrong in whichever direction the ledger happens to sit.
 *
 * Both directions were observed. A `posture-review` halt recorded
 * `stepsNotRun: 5` — all five declared steps unrun — for a run that had already
 * committed four `TOOL_CALL` rows. And `access-posture` declares 3 steps while
 * its runs commit 4 to 6, so the same expression goes NEGATIVE there.
 *
 * `0` could not be used instead: on the static path it is a real and meaningful
 * value (a run halted after its last step), so overloading it would make the
 * honest zero unreadable.
 *
 * The run stays `FAILED` rather than gaining a `HALTED` status of its own.
 * Adding an enum value is safe to WRITE under a rolling deploy and unsafe to
 * READ: a container still running the old build would fail to deserialise a
 * status its client does not know, taking the whole run list down for the
 * duration of the rollout. The cap is carried by the audit action, the details
 * and the message instead — all three of which an old build reads as strings.
 */
export async function haltRunAtCap(
    ctx: RequestContext,
    runId: string,
    halt: RunCapHalt,
    stepsNotRun: number | null,
): Promise<string> {
    // An operator's abort stands, as in `failRun` (#5366).
    if (!(await updateRun(ctx, runId, {
        status: 'FAILED',
        completedAt: new Date(),
        errorMessage: halt.message,
    }))) return 'ABORTED';
    recordAgentRunCapHalt({ cap: halt.kind, source: halt.source });
    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: ctx.apiKeyId ? 'API_KEY' : 'USER',
        entity: 'WorkflowRun',
        entityId: runId,
        // A distinct action, not a `WORKFLOW_RUN_FAILED` with a special
        // message. An operator filtering the trail for cap halts must not have
        // to grep prose to find them.
        action: 'WORKFLOW_RUN_CAP_HALTED',
        requestId: ctx.requestId,
        // Every field named at the sink, none spread. All six are structural
        // facts about the ceiling — a cap kind, two integers, a source, and how
        // much work stopped. None of them is content, and none of them can
        // become content when the halt type grows a field.
        detailsJson: {
            category: 'access',
            cap: halt.kind,
            capSource: halt.source,
            limit: halt.limit,
            used: halt.used,
            refused: halt.refused,
            stepsNotRun,
        },
        metadataJson: { apiKeyId: ctx.apiKeyId ?? null, agentId: ctx.agentId ?? null },
    }).catch(() => undefined);
    return 'FAILED';
}
