import { init, observe } from '@flue/runtime';
import type { FlueEvent, FlueEventContext } from '@flue/runtime';

import type { RequestContext } from '@/app-layer/types';
import type { WorkflowDefinition } from '@/lib/agentic/workflow-types';
import type { RunDriverOutcome } from '@/lib/agentic/drivers/types';
import { recordStep } from '@/lib/agentic/drivers/step-recorder';
import { recordExternalToolDecision } from './tool-decision';
import { toolCallIdsOf } from './turn-tool-calls';
import {
    externalResidencyRefusal,
    type ExternalAiAcknowledgement,
} from '../external-residency-gate';
import { onSameRoute, providerIdOf, type FlueModelRole } from './model-selection';
import {
    updateRun,
    failRun,
    haltRunAtCap,
    haltRunAtGuard,
    haltRunAtKill,
    isRunAborted,
    type CapBesideKill,
} from '@/lib/agentic/drivers/run-settlement';
import { getRunRow, proposedItemsSoFar } from '@/lib/agentic/drivers/run-store';
import { SerialQueue, serialised } from '@/lib/agentic/engine-tools/serial-queue';
import { latchOnGuardBlock } from '@/lib/agentic/circuit-breaker-store';
import { isProposeTool, proposedItemCount } from '@/lib/mcp/tools/propose-tools';
import { createRunBudget, resolveRunCaps, type RunCapHalt } from '@/lib/agentic/run-caps';
import { resolveMcpInvocation } from '@/lib/mcp/auth';
import { guardDelegateAnswer } from './tools-adapter';
// `computeInputDigest` STAYS, the other three LEAVE. #2786 records the Art 12
// digest on the MODEL_CALL step so the run timeline can link to the decision
// row, and that line lives here; `logAiDecision`, `PrismaTx` and
// `runInTenantContext` moved out with `recordModelDecision` into
// `./model-decision`, which is what made the sessionRef join testable.
import { computeInputDigest } from '@/app-layer/ai/decision-log';
import { logger } from '@/lib/observability/logger';

import { FLUE_USAGE_KEY, InflectAgent, type FlueUsageReport } from './agent';
import { recordModelDecision } from './model-decision';
import { flueModelIsRegistered } from './providers';
import { refusalMessage } from './driver-plan';
import { SkillLoadError } from './skills/index';
import { skillPinDrift } from './skills/resolve';
import { resolveRunSkillMount } from './skills/tenant-mount';
import { bindRun, releaseRun } from './run-binding';
import { readTurnCaps } from '@/lib/agentic/turn-caps-policy';
import { releaseDelegationCounts, DELEGATION_TOOL_NAME } from './delegation-gate';
import {
    resolveKillState,
    killRefusalMessage,
    KILL_SWITCH_DRILL_AGENT_ID,
    type KillVerdict,
} from '@/lib/agentic/kill-switch';
import { recordAgentKillRefusal } from '@/lib/observability/integration-metrics';
import { ensureFlueRuntime } from './runtime-start';
import { openDeclaredRunInput, runMessage } from './run-message';
import { promptTokensOf } from './prompt-tokens';
import type { PeerReplyEnvelope } from '../a2a-peer-reply-input';
import { recordWorkflowContextIntegrityHalt } from '@/lib/observability/metrics';
import {
    flueToolsFor,
    type FlueToolDefinition,
    type StepGuardObservation,
} from './tools-adapter';

/**
 * EXECUTING A FLUE RUN: bind, dispatch, record what happened, charge for it.
 *
 * ── LOADED ONLY BY DYNAMIC IMPORT ───────────────────────────────────────────
 *
 * This module's graph reaches `@flue/runtime` and `@earendil-works/pi-ai`,
 * both ESM-only with no `require` condition. `driver.ts` reaches it through
 * `await import('./execute')` on the path that has already decided a Flue run
 * is happening, so no suite that merely touches the driver registry has to
 * load an ESM package.
 *
 * That ONE dynamic edge is the whole boundary, and it names a RELATIVE module
 * rather than an `@flue/*` one on purpose. Inside the boundary the ESM
 * packages are imported STATICALLY — `flue-refused-capabilities` reports any
 * dynamic `@flue/*` import as reaching every name the package exports, which
 * is the correct reading: a dynamic specifier is exactly how a ban on named
 * imports gets routed around. `import { init }` says what is reached and can
 * be checked; `await import('@flue/runtime')` says nothing.
 *
 * ── WHY THE TWO RECORD-ONLY STEP KINDS EXIST ────────────────────────────────
 *
 * `MODEL_CALL` and `TOOL_CALL` have been in `WorkflowStepKind` since the
 * provenance migration with NO WRITER. The static driver cannot meet them:
 * they are not shapes a definition declares but facts about what an engine
 * DID. This is the writer they were added for, and both go through
 * `recordStep` — the one write seam
 * (`tests/guards/workflow-step-single-write-seam.test.ts`) — so each carries
 * its hash-chained audit row exactly as a static step does.
 *
 * ── THE CAPS APPLY HERE TOO, AND THAT IS THE POINT OF THE WRAPPER ───────────
 *
 * An agentic loop is precisely the thing the run caps exist for: it decides
 * for itself how many tools to call and how long to keep going. So the budget
 * is the same `createRunBudget` the static driver builds, seeded the same way
 * from what earlier segments spent, and it is charged at the only place this
 * engine has a per-action boundary — inside each tool call.
 */

/**
 * Severity order for folding a call's two guard slices into one verdict.
 *
 * Written as data rather than as a comparison chain so that adding a fourth
 * verdict is a compile error here — `Record<AgentGuardVerdict, number>` cannot
 * miss a member — rather than a silently wrong ordering.
 */
const RANK: Record<StepGuardObservation['verdict'], number> = {
    CLEAN: 0,
    FLAGGED: 1,
    QUARANTINED: 2,
};

/**
 * A cap that fired mid-dispatch.
 *
 * Held rather than thrown out of the run, because a throw from inside a tool
 * is, to the runtime, a tool error the model may simply try around. The latch
 * refuses every SUBSEQUENT tool call outright, the next MODEL call is refused
 * by `beforeModelCall` (#4196), and the run is settled at the cap — so the
 * ceiling is enforced immediately and recorded honestly. A run that was also
 * killed is settled at the kill, with the cap carried beside it (#4230).
 */
interface CapLatch {
    halt: RunCapHalt | null;
}

/** A kill switch found engaged before a model call, mid-dispatch (#4196). */
interface KillLatch {
    verdict: KillVerdict | null;
    /**
     * Had a cap ALREADY latched when the kill was first found? (#4230)
     *
     * The order in which THIS PROCESS observed the two, which is the question
     * #4209 settled on, and not when either happened: `RunCapHalt` carries no
     * time, and a kill's `engagedAt` is the operator's clock.
     */
    afterCap: boolean;
}

/**
 * The cap that also latched on a run being settled as killed, or `null`.
 *
 * Both facts stay on the record: the kill names the status, and the cap's
 * metric and fields still reach the trail. The order is known because the cap
 * latch is written once and the kill latch notes, when the kill is first
 * found, whether the cap was already set. A cap that latched later, at a tool
 * call still in flight, leaves `afterCap` false.
 */
function capBesideKill(latch: CapLatch, killed: KillLatch): CapBesideKill | null {
    if (latch.halt === null) return null;
    return { halt: latch.halt, observedFirst: killed.afterCap ? 'CAP' : 'KILL' };
}

// MOVED to a leaf module (#3869). This file imports `@flue/runtime`, an
// ESM-only optional dependency absent from the node/jsdom Jest projects, so an
// app-layer reader importing the constant from here failed to LOAD rather than
// failing an assertion. Re-exported so every existing importer is unaffected.
export { EMPTY_TOOLSET_MESSAGE } from './empty-toolset-message';
import { emptyCatalogueMessage } from '@/lib/agentic/empty-catalogue-message';


/**
 * ONE MODEL CALL'S OWN USAGE — the leaf level, not a response aggregate.
 *
 * The runtime reports usage at two levels and says which is which: a `turn`
 * event is "one model call", carrying "provider-reported token and cost usage
 * for this single call", and "turn usage is the leaf level — `operation` and
 * `compaction` roll-ups already include it"
 * (`@flue/runtime/docs/reference/events.md`, `ModelResponse.usage`). The hooks
 * report only the roll-up: `useResponseFinish` "runs after the final finish
 * cycle … its `response.usage` and `response.toolCalls` aggregates are final"
 * (`agent-hooks-api.md`), and `useAgentFinish`'s is "the aggregate usage so
 * far". So the hook the agent already declares can never answer "what did THIS
 * call cost", and the event stream is the only surface that can.
 */
interface TurnRecord {
    totalTokens: number;
    tokensIn: number;
    tokensOut: number;
    /** The call's own wall clock. `null` on the aggregate fallback below. */
    durationMs: number | null;
    /**
     * WHICH ROLE made the call (D-L3-1). A `turn` event emitted inside a
     * delegation carries the runtime's `taskId`; the parent's own calls carry
     * none. So `taskId` present is a WORKER call and absent is the
     * SUPERVISOR's. The aggregate fallback is labelled supervisor: it is the
     * parent response's own roll-up.
     */
    role: FlueModelRole;
}

/**
 * WHICH MODEL CALL ISSUED A TOOL CALL, recorded on that call's TOOL_CALL step
 * as `outputJson.modelTurn` (owner decision 2026-11-15, Inspect task 9).
 *
 * Flue records ONE MODEL_CALL step per dispatch, after every call in it, so
 * the ledger alone cannot say whether two tool calls came from the same model
 * reply or from two. The runtime can: its `turn` event (one per model call,
 * emitted when the reply ends and BEFORE that reply's tool calls run) carries
 * the reply, whose `toolCall` blocks name the ids the tool `run`s then receive
 * as `toolCallId`. So each id is mapped to the call that issued it, and the
 * step names it.
 *
 * `segment` is the seq the dispatch started at (`fromSeq`) and `call` the
 * 1-based ordinal of the model call within it, in the order the runtime
 * reported them (a worker's calls and a compaction count too: each is a model
 * call). The pair, because the ordinal restarts with every dispatch and a
 * resumed run's dispatches are not always separated by a MODEL_CALL step (a
 * dispatch that throws records none). Absent where the runtime named no turn
 * for the id, and on every step written before this existed: a reader treats
 * absence as "not recorded", never as a turn.
 *
 * In `outputJson`, not `inputJson`: a TOOL_CALL's input is the model's
 * arguments, and a key added to them could not be told from an argument of
 * that name (the reason `WorkflowStep.subagentName` is a column). Flue's tool
 * outputs are the engine's own objects (`{ error }`, `{ refused }`), and the
 * step projection lifts this key out into `RunStepFeedRow.modelTurn`, so the
 * `outputJson` every reader of the feed sees is what it was.
 */
export interface FlueModelTurn {
    segment: number;
    call: number;
}

/** A dispatch's tokens split by the role that spent them. Sums to the total. */
function tokensByRole(turns: readonly TurnRecord[]): Record<FlueModelRole, number> {
    const out: Record<FlueModelRole, number> = { supervisor: 0, worker: 0 };
    for (const t of turns) out[t.role] += t.totalTokens;
    return out;
}

// `recordModelDecision` and `aiSystemIdFor` USED TO LIVE HERE. #2791 moved
// them to `./model-decision` so the Art 14 `sessionRef` join could be tested
// against a real database — `execute.ts` statically imports `@flue/runtime`,
// so no CJS suite can load it, and a structural test cannot answer "does the
// value the writer stores equal the value the stamper queries". `settleTurns`
// below calls the extracted function once per TURN rather than once per
// dispatch, which is the whole of this branch.

export async function executeFlueRun(
    ctx: RequestContext,
    runId: string,
    def: WorkflowDefinition,
    fromSeq: number,
    runStartMs: number,
    modelSpecifier: string,
    /**
     * Postures the DRIVER read, handed down rather than re-read here (#3872).
     *
     * This module deliberately holds no Prisma — `runInTenantContext` moved out
     * with `recordModelDecision` so the engine's static graph stays thin — and
     * the acknowledgement travelling WITH the run is also the right semantics:
     * the question is what permitted this run, not what is set now, and between
     * the two an admin can have withdrawn it mid-run. Same argument the
     * policy-card version's build-time read makes.
     *
     * Optional so every existing caller and test compiles unchanged; absent
     * reads as unacknowledged, which is the refusing direction.
     */
    postures: {
        externalAiAcknowledgement?: ExternalAiAcknowledgement;
        /**
         * The WORKER role's specifier (D-L3-1): the model the run's subagents
         * ask for. Absent means the supervisor's, which is every caller that
         * predates the role axis — so their runs are unchanged.
         */
        workerModelSpecifier?: string;
    } = {},
): Promise<RunDriverOutcome> {
    const workerModelSpecifier = postures.workerModelSpecifier ?? modelSpecifier;
    // BOOT FIRST, and check the specifier against what actually got
    // registered. An unregistered model would otherwise surface from inside pi
    // as a stream error, mid-run, with the run row already created and an
    // agent already dispatched — where here it is a named refusal naming the
    // configuration gap.
    // ── THE KILL SWITCH, BEFORE ANYTHING IS SENT ANYWHERE ───────────────────
    //
    // `assertNotKilled` gates the TOOL boundary, which is the only place this
    // was consulted. On this engine that is too late by one model call: with a
    // switch engaged the run still booted the runtime, assembled the tenant's
    // content into a prompt, sent it to the model provider and wrote its Art
    // 12 decision row — and only a TOOL call it then tried to make was
    // refused. A run that makes no tool call was never stopped at all.
    //
    // "No agent is running anywhere in this deployment" is what the platform
    // refusal message promises an operator. A model call is the agent running.
    //
    // First, before `ensureFlueRuntime`, because booting the runtime and
    // resolving the invocation are both work a killed run should not cause.
    // Uncached for the reason `kill-switch.ts` gives: a kill state that lags by
    // one execution cycle is this control failing at the moment it matters.
    const kill = await resolveKillState(ctx.tenantId, ctx.agentId ?? null);
    if (kill) {
        // The drill drives the same gate against a canary id; its refusals must
        // not be counted with real ones. Derived from the agent id rather than
        // passed in, so no caller can mark a real refusal as a drill.
        recordAgentKillRefusal({
            scope: kill.scope,
            drill: ctx.agentId === KILL_SWITCH_DRILL_AGENT_ID,
        });
        const status = await haltRunAtKill(ctx, runId, kill, killRefusalMessage(kill.scope));
        return { status, stepFailures: 0 };
    }

    // THE ROLE NEVER CHOOSES THE ROUTE (D-L3-1, G1). Both specifiers were
    // resolved under one set of residency terms and `resolveFlueModel` never
    // gives them different providers; this is the engine's own check of that,
    // before the runtime boots, so a worker can never be the way a run's
    // content reaches a provider its supervisor could not.
    if (!onSameRoute(workerModelSpecifier, modelSpecifier)) {
        const status = await failRun(ctx, runId, refusalMessage('WORKER_ROUTE_MISMATCH'));
        return { status, stepFailures: 0 };
    }

    const providers = await ensureFlueRuntime();
    // BOTH ROLES must be registered: a worker model the runtime does not carry
    // would otherwise fail inside pi on the first delegation, mid-run.
    if (
        !flueModelIsRegistered(modelSpecifier, providers) ||
        !flueModelIsRegistered(workerModelSpecifier, providers)
    ) {
        const status = await failRun(ctx, runId, refusalMessage('MODEL_NOT_REGISTERED'));
        return { status, stepFailures: 0 };
    }

    const initial = await getRunRow(ctx, runId);
    let costTokens = initial.costTokens ?? 0;

    // THE RUN'S DECLARED INPUT (#3710), read out of the sealed context under
    // verification — the keys the definition lists in `requiredInput` and
    // nothing else, cleaned, neutralised, fenced and labelled as data by
    // `./run-message`. Refused BEFORE anything is sent: a run whose context will
    // not verify, or whose declared input cannot be read, is a run the model
    // would be asked to do without knowing what it is about.
    const declared = openDeclaredRunInput({
        tenantId: ctx.tenantId,
        runId,
        def,
        storedJson: initial.contextJson ?? null,
        storedHash: initial.contextHash ?? null,
    });
    if (!declared.ok) {
        if (declared.integrityCode) recordWorkflowContextIntegrityHalt({ code: declared.integrityCode });
        const status = await failRun(ctx, runId, declared.message);
        return { status, stepFailures: 0 };
    }

    // A PEER'S REPLY TO A TASK THIS RUN SENT (#3744), claimed at the step
    // boundary rather than carried in the sealed context.
    //
    // It cannot be in `declared.input`: that is the definition's
    // `requiredInput` read from the context sealed at START, and a reply
    // arrives after that seal. So it is read fresh here, per segment, and the
    // ledger insert inside `claimPeerRepliesForRun` is what stops a second
    // segment showing the model the same answer twice.
    //
    // DYNAMIC IMPORT, as `a2a-inbound.ts` reaches `workflow-runs`: the usecase
    // touches Prisma, and the engine's static graph is deliberately thin.
    //
    // A failure here never fails the run. The reply is kept and stays
    // undelivered, which is the same outcome as a peer that has not answered
    // yet — a run must not die because a ledger read did.
    let peerReplies: readonly PeerReplyEnvelope[] = [];
    try {
        const { claimPeerRepliesForRun } = await import('@/app-layer/usecases/a2a-reply-delivery');
        const claimed = await claimPeerRepliesForRun(ctx, runId);
        peerReplies = claimed.deliver;
    } catch (err) {
        logger.warn('a2a.reply_claim_failed', {
            component: 'flue-execute',
            tenantId: ctx.tenantId,
            runId,
            // The error's NAME, never its message. This catch covers
            // `guardUntrustedInput`, which is handed the peer's reply body and
            // this transaction — so a throw from its own write can carry the
            // scanned text in its message, and that text would land in a log
            // line, which is the one place agent input is neither guarded nor
            // reviewable. The name says which layer failed, which is what this
            // line is for; the row stays unclaimed either way.
            reason: err instanceof Error ? err.name : 'unknown',
        });
    }

    // The message is computed ONCE and reused: it is dispatched, and it is also
    // what every decision row's `sanitizedInput` digest is taken over — the run
    // input inside it included. Two calls to `runMessage` are two chances for
    // the digest to stop naming the prompt the model actually saw.
    //
    // The peer replies go in HERE for that reason: the digest must cover them,
    // because they are part of the prompt the model saw.
    const message = runMessage(def, declared.input, peerReplies);

    // The SETTLED terms — membership, key scopes, policy card, autonomy
    // ceiling — resolved once, here, exactly as the static driver does.
    // `actionsAlready` seeds the per-run action budget with what earlier
    // segments spent, so a run with three checkpoints does not get four.
    const invocation = await resolveMcpInvocation(ctx, { actionsAlready: fromSeq, runId });

    const budget = createRunBudget({
        caps: resolveRunCaps(invocation.policyCard?.inForce.value ?? null, initial.tokenCap),
        now: () => Date.now(),
        // The RUN's start, not this segment's.
        startedAtMs: runStartMs,
        spent: {
            STEPS: fromSeq,
            TOOL_CALLS: fromSeq,
            PROPOSALS: await proposedItemsSoFar(ctx, runId),
            TOKENS: costTokens,
        },
    });

    // ── The wall clock, charged BEFORE dispatch ─────────────────────────────
    //
    // A CEILING WORTH NAMING: nothing here can interrupt a model mid-turn, so
    // a run that starts inside its wall clock can finish outside it. Every
    // later tool call re-checks, and so does `beforeModelCall` before every
    // later model call (#4196), so a run overshoots by at most the one call in
    // flight. Upgrade path when that is not tight enough: pass an
    // `AbortSignal` into the dispatch.
    const preflight = budget.charge('RUNTIME_MS', 0);
    if (preflight) {
        const status = await haltRunAtCap(ctx, runId, preflight, null);
        return { status, stepFailures: 0 };
    }

    // WHAT THE GUARD SAID, collected per call so the step row can carry it.
    //
    // Keyed by `toolCallId` because tool calls can overlap: a map keyed by
    // tool NAME would let a second call to the same tool overwrite the first's
    // verdict, and the row that lost would be recorded as unscanned.
    //
    // Both slices of one call fold into the WORST verdict seen. A call whose
    // arguments were clean and whose result was flagged is a flagged call —
    // taking the last would report whichever slice happened to finish second.
    const seen = new Map<string, StepGuardObservation>();
    // THE RUN'S WORST GUARD VERDICT, kept separately from `seen`.
    //
    // `seen` is consumed: `takeVerdict` REMOVES each entry as its step is
    // recorded, so by the time the run settles the map is empty and cannot
    // answer "did a guard fire during this run". That is correct for `seen`'s
    // own job and useless for this one, so the fold is kept here as it happens.
    // Rule ids ride along because the settle message names which rule fired and
    // never the content that tripped it.
    let worst: StepGuardObservation['verdict'] = 'CLEAN';
    let worstRuleIds: readonly string[] = [];

    // WHICH STEP a propose call belongs to. `wrapForLedger` allocates the step
    // seq before it invokes the tool and records it here; the adapter's closure
    // reads it back by `toolCallId` on its way into `runProposeTool`, so an
    // `AgentProposal` this run queued names the run and the step that queued
    // it. Keyed rather than held in a field for the same reason the guard
    // observations above are: the runtime may have more than one call in
    // flight, and a shared field would attribute one call's proposals to
    // another's step.
    const stepOfCall = new Map<string, number>();

    /**
     * EVERY MODEL CALL THIS SEGMENT MADE, in the order the runtime reported it.
     *
     * Filled from the event stream rather than from the reply, because the
     * reply cannot answer the question. `turn` is the runtime's per-model-call
     * event — "one model call is one turn" — and `turn.response.usage` is that
     * single call's provider-reported usage; every hook an agent can declare
     * sees only the roll-up (see `TurnRecord` for the citations).
     *
     * `observe()` is isolate-global — "the subscription covers all agents,
     * harnesses, sessions" — so the filter is what makes this THIS run's
     * accounting. `ctx.id` is documented as "the agent instance id; equals the
     * `instanceId` stamped on the context's events", and the instance id is the
     * run id: the dispatch below is `init(InflectAgent, { id: runId })`.
     *
     * The subscriber is deliberately a push onto an array and nothing else. It
     * runs "synchronously from the event emit path", so a DB write here would
     * sit inside the model loop; the runtime's own instruction is to "queue
     * substantial work outside the callback". The queue is drained at every
     * exit below.
     */
    const turns: TurnRecord[] = [];
    // WHICH MODEL CALL ISSUED EACH TOOL CALL (`FlueModelTurn`). Counted before
    // the usage check below: a call the provider reported no usage for is
    // still a call, and its tool calls still came from it. Taken (deleted) by
    // the step that records the call, as `seen` is.
    let modelCallsSeen = 0;
    const turnOfCall = new Map<string, FlueModelTurn>();
    const onTurn = (event: FlueEvent, eventCtx: FlueEventContext): void => {
        if (event.type !== 'turn' || eventCtx.id !== runId) return;
        modelCallsSeen += 1;
        // The reply's tool-call IDS, never its text (`toolCallIdsOf`).
        const callIds = toolCallIdsOf(event.response);
        for (const id of callIds) turnOfCall.set(id, { segment: fromSeq, call: modelCallsSeen });
        // How this call ended, as codes and counts: why a run that was offered
        // tools made none is otherwise unreadable (the reply's text is never
        // logged). Inspect's Flue samples are read from this line (#3667, 2.2).
        // Block TYPES only ('thinking', 'text', 'toolCall'), never a block.
        logger.info('flue-driver: model call settled', {
            component: 'agentic',
            runId,
            call: modelCallsSeen,
            purpose: event.purpose,
            role: event.taskId ? 'worker' : 'supervisor',
            finishReason: event.response.finishReason ?? null,
            isError: event.isError,
            toolCalls: callIds.length,
            requestedModel: event.request?.requestedModel ?? null,
        });
        const usage = event.response.usage;
        // Absent "when the provider reported none". Nothing was measured, so
        // nothing is claimed — the same reading `readUsage` takes.
        if (!usage) return;
        // Compaction turns are NOT filtered out. `purpose` distinguishes an
        // agent turn from a summarisation one, but both are model calls that
        // spent a tenant's tokens, and a charge that skipped compaction would
        // under-bill exactly the runs long enough to need it.
        turns.push({
            totalTokens: usage.totalTokens,
            tokensIn: promptTokensOf(usage),
            tokensOut: usage.output,
            durationMs: event.durationMs,
            role: event.taskId ? 'worker' : 'supervisor',
        });
    };
    /** The call that issued this tool call, once: the entry is that call's. */
    const takeTurn = (toolCallId: string | undefined): FlueModelTurn | undefined => {
        if (toolCallId === undefined) return undefined;
        const turn = turnOfCall.get(toolCallId);
        turnOfCall.delete(toolCallId);
        return turn;
    };
    /**
     * Registered inside the `try` so the `finally` below is its only disposer —
     * `flueToolsFor` and `bindRun` both throw, and a subscriber registered
     * above them would outlive a run that never dispatched.
     */
    let stopObserving: (() => void) | undefined;

    /**
     * CHARGE AND RECORD WHAT THE MODEL CALLS SPENT, then persist it.
     *
     * ── THE ONE PERSIST SEAM FOR `costTokens` ───────────────────────────────
     *
     * Called at the head of the success path AND at the head of the catch, and
     * that pairing is the whole point. `review.check` leaves by throwing on
     * both of its refusal paths, so the catch is the NORMAL exit for a guard
     * block and for a flag — and until this existed every one of those settles
     * wrote a `costTokens` that excluded the segment that had just been spent.
     * The tenant's monthly budget is `_sum: { costTokens }` over `WorkflowRun`
     * (`monthly-budget-policy.ts`), so those tokens were free; worse, a FLAGGED
     * run re-seeds its budget from the row on resume, handing itself back a
     * ceiling it had already spent.
     *
     * `splice` rather than a read: draining makes a second call a no-op, so the
     * catch cannot re-charge turns the success path already recorded.
     */
    const settleTurns = async (finalText: string | null): Promise<void> => {
        const pending = turns.splice(0);
        for (const [i, turn] of pending.entries()) {
            costTokens += turn.totalTokens;
            // The settled text belongs to the LAST call and to no other.
            await recordModelDecision(
                ctx,
                // The run id, for the Art 14 `sessionRef` join #2791 added —
                // an identity rather than a second digest, so a human's
                // resume or abort can find every row this run decided.
                runId,
                def,
                message,
                // The settled text belongs to the LAST call and to no other: a
                // response settles when the model stops calling tools, so its
                // text is that turn's output. Giving every row the same text
                // would claim each call produced the whole answer.
                i === pending.length - 1 ? finalText : null,
                // THIS call's tokens, not the dispatch aggregate — the whole
                // point of reading the event stream.
                { tokensIn: turn.tokensIn, tokensOut: turn.tokensOut },
                // THE ROLE'S model, not the run's: a worker call recorded
                // under the supervisor's model would put the wrong model on
                // the Art 12 row the moment the two differ (D-L3-1).
                turn.role === 'worker' ? workerModelSpecifier : modelSpecifier,
                turn.durationMs,
            );
        }
        // stepCount RIDES WITH costTokens, and unconditionally.
        //
        // `stepCount` is how a resumed run knows where it got to:
        // `resumeWorkflowRun` re-enters at `run.stepCount`. The Flue engine
        // wrote it on its two TERMINAL exits only — COMPLETED and the TOKENS
        // cap halt — so a run halted by a guard FLAG kept whatever value it
        // started the segment with. That run is `AWAITING_APPROVAL`, which is
        // precisely the resumable state: approving it re-ran the segment from
        // the beginning, re-charging its tokens and re-doing its tool calls.
        //
        // Here rather than at each exit, because this is already the single
        // writer for the run's progress — the comment in `settleAtGuard`
        // explains why a second writer for the same number is how the two
        // drift, and that argument covers `stepCount` exactly as it covers
        // `costTokens`.
        //
        // UNCONDITIONAL, so the early return that used to sit above this is
        // gone. `seq` also advances on TOOL_CALL steps, which the ledger
        // numbers independently of model turns, so a dispatch with an empty
        // `turns` array can still have made durable progress worth recording.
        await updateRun(ctx, runId, { costTokens, stepCount: seq });
    };

    /**
     * Settle the run on its guard verdict, or answer `null` if no guard fired.
     *
     * ONE implementation for both exit paths. The success path and the catch
     * both need this and they need it to agree — two copies is how a flag
     * ends a thrown run correctly and a tidy one silently.
     *
     * The breaker call comes FIRST and only on a block. It is the half that
     * makes a repeat offender stoppable rather than merely recorded, and it is
     * awaited before the settle so a run that blocks and then fails to write
     * its own row has still been counted.
     */
    const settleAtGuard = async (): Promise<RunDriverOutcome | null> => {
        if (worst === 'CLEAN') return null;

        if (worst === 'QUARANTINED' && ctx.agentId) {
            // NEVER throws: `latchOnGuardBlock` swallows its own failure and
            // returns a null result, which is the right direction here. The
            // run is being stopped either way, and a breaker that cannot count
            // must not also prevent the stop from being recorded.
            await latchOnGuardBlock(ctx.tenantId, ctx.agentId, new Date());
        }

        // NO `updateRun({ costTokens })` here, and its absence is the fix
        // rather than an omission: `settleTurns` already persisted the charge
        // before either exit path reached this. A second writer for the same
        // number is how the two drift, and the one that used to sit here wrote
        // a total that excluded the segment it was settling.
        const status = await haltRunAtGuard(ctx, runId, worst, worstRuleIds);
        return { status, stepFailures };
    };

    // NAMED, so the delegate-answer scan below can feed the SAME accumulator
    // (#3473). It was an inline closure, which is fine for one caller and wrong
    // for two: a second copy would track its own `worst` and the run would
    // settle on whichever of the two happened to be read.
    const noteVerdict = (o: StepGuardObservation): void => {
        const prior = seen.get(o.toolCallId);
        seen.set(o.toolCallId, prior && RANK[prior.verdict] >= RANK[o.verdict] ? prior : o);
        if (RANK[o.verdict] > RANK[worst]) {
            worst = o.verdict;
            worstRuleIds = o.ruleIds;
        }
    };

    const offered = flueToolsFor(
        invocation,
        noteVerdict,
        (toolCallId) => {
            const stepSeq = stepOfCall.get(toolCallId);
            return stepSeq === undefined ? undefined : { runId, stepSeq };
        },
        // A read-only definition is offered no propose tool (#3749).
        { readOnly: def.readOnly === true },
    );

    // ── ROUTING AN ERP'S ROWS OUTSIDE THE DEPLOYMENT IS A TRANSFER (#3872) ──
    //
    // HERE, and not earlier, because the gate reads the OFFERED set: a tool
    // withheld above transfers nothing, since the model never sees it. And not
    // later, because it must precede the first model call — after one, the
    // transfer the gate exists to refuse has already happened.
    //
    // The whole run refuses rather than the business-system tools being dropped
    // and the run continuing. A run that answers a question about an ERP it was
    // silently prevented from reading is worse than no answer, and the omission
    // list is not something the model is obliged to mention.
    const transferRefusal = externalResidencyRefusal({
        providerId: providerIdOf(modelSpecifier),
        offered: offered.externalConnections.map((c) => ({
            name: c.connectionName,
            connectionId: c.connectionId,
            connectionName: c.connectionName,
            reachesBusinessSystem: c.reachesBusinessSystem,
        })),
        acknowledgement: postures.externalAiAcknowledgement ?? { at: null, byUserId: null },
    });
    if (transferRefusal) {
        const status = await failRun(ctx, runId, transferRefusal.message);
        return { status, stepFailures: 0 };
    }
    const latch: CapLatch = { halt: null };
    const killed: KillLatch = { verdict: null, afterCap: false };
    /** An operator's Abort, found before a model call (#5366). */
    const aborted = { byOperator: false };
    let seq = fromSeq;
    let stepFailures = 0;

    /**
     * ASKED BY THE INTERCEPTOR BEFORE EVERY MODEL CALL (#4196).
     *
     * The kill check before boot stops a run that is already killed. This one
     * stops a run that is killed WHILE it runs. Before it existed, a kill
     * engaged mid-run refused each tool call at the funnel, and the refusal
     * reached the model as a tool error. The model was called again, and the
     * run settled COMPLETED.
     *
     * In order:
     *   1. The kill switch, uncached, for the reason the boot check gives. A
     *      read that throws refuses the call, as `assertNotKilled` does.
     *   1b. The run's own status (#5366). An operator's Abort writes ABORTED
     *      on the row while the dispatch runs; without this read the model was
     *      called again and the run settled over the abort. Read only when no
     *      kill is engaged, so a kill costs no extra query.
     *   2. A cap that latched at a tool call, or at a check below on an
     *      earlier call.
     *   3. The wall clock, which was otherwise re-checked only at a tool call.
     *   4. The tokens this dispatch has already spent, which were otherwise
     *      charged only after the dispatch. `turns` holds each settled call's
     *      usage, so this charges the calls made so far and the final charge
     *      then adds only what is left.
     *
     * THE KILL IS READ BEFORE THE LATCHED CAP (#4230). With the latch first,
     * a run that had hit a cap never read the switch again. An operator's kill
     * then left no trace: no refusal was counted, no `WORKFLOW_RUN_AGENT_KILLED`
     * row was written, and the run settled as if only the budget had stopped
     * it. Reading the switch costs one query on a run that is already stopping.
     *
     * Each refusal is latched before the throw, so the settle names the kill
     * or the cap and not the error the runtime turns the throw into.
     */
    const beforeModelCall = async (): Promise<void> => {
        const kill = await resolveKillState(ctx.tenantId, ctx.agentId ?? null);
        if (kill) {
            recordAgentKillRefusal({
                scope: kill.scope,
                drill: ctx.agentId === KILL_SWITCH_DRILL_AGENT_ID,
            });
            // Noted at the FIRST finding only. A later finding can see a cap
            // that latched after the kill, and would report the order backwards.
            if (killed.verdict === null) killed.afterCap = latch.halt !== null;
            killed.verdict = kill;
            throw new Error(killRefusalMessage(kill.scope));
        }

        if (aborted.byOperator || (await isRunAborted(ctx, runId))) {
            aborted.byOperator = true;
            throw new Error('This run was aborted by an operator.');
        }

        if (latch.halt) throw new Error(latch.halt.message);

        const runtimeHalt = budget.charge('RUNTIME_MS', 0);
        if (runtimeHalt) {
            latch.halt = runtimeHalt;
            throw new Error(runtimeHalt.message);
        }

        const spentSoFar = costTokens + turns.reduce((n, t) => n + t.totalTokens, 0);
        const tokenHalt = budget.charge('TOKENS', spentSoFar - budget.used('TOKENS'));
        if (tokenHalt) {
            latch.halt = tokenHalt;
            throw new Error(tokenHalt.message);
        }
    };

    // ONE CALL AT A TIME (Inspect 1.7, owner decision 2026-12-18). The runtime
    // starts a turn's calls side by side, and the review latch refuses only a
    // call that starts after a flag: a read asked for beside a flagged one
    // completed 5 ms after the flag (run 50328498677). Queued, each call starts
    // after the one before has recorded its verdict.
    const callQueue = new SerialQueue();
    const tools = offered.tools.map((tool) => serialised(callQueue, wrapForLedger(ctx, runId, tool, latch, budget, {
        nextSeq: () => seq++,
        noteOrigin: (id, stepSeq) => { stepOfCall.set(id, stepSeq); },
        forgetOrigin: (id) => { stepOfCall.delete(id); },
        onFailure: () => { stepFailures += 1; },
        // TAKEN, not read: the entry is this call's, and leaving it in the map
        // would both leak for the life of the run and let a later call with a
        // recycled id inherit a verdict that was not its own.
        takeVerdict: (id) => {
            const o = seen.get(id);
            seen.delete(id);
            return o;
        },
        // TAKEN, as the verdict is, and for the same two reasons.
        takeTurn: (id) => takeTurn(id),
    })));

    // THE SKILLS THIS DEFINITION ASKS FOR, resolved here rather than in the
    // agent (#3470). The resolver refuses a name the shipped corpus does not
    // contain, so a definition cannot conjure expertise that is not on disk
    // and reviewed — the same shape as the tool set: the agent receives
    // documents, never the ability to go and find documents. It adds this
    // tenant's OWN approved skills on the workflow (#3680), read under this
    // run's tenant context and gated exactly as at admission.
    //
    // A refusal SETTLES the run with its reason (Step 2d), as the Tool Runner
    // engine's does, rather than escaping the segment as a throw: the
    // conformance scenario "a refused skill never reaches the model" asks both
    // engines for the same named outcome.
    let mount: Awaited<ReturnType<typeof resolveRunSkillMount>>;
    try {
        mount = await resolveRunSkillMount(ctx, def);
    } catch (err) {
        if (!(err instanceof SkillLoadError)) throw err;
        const status = await failRun(ctx, runId, `skill_not_mountable: ${err.message}`);
        return { status, stepFailures: 0 };
    }
    const { documents: skills, pins: currentPins } = mount;

    // …AND THEY ARE THE ONES THIS RUN WAS PINNED TO (#3666). The row recorded
    // each skill's hash when the run was admitted; a deploy between segments
    // can change a skill's text, and a run that carried on would then be
    // taught something its own row does not describe. Refused before dispatch,
    // like the kill switch, so nothing reaches the model under the wrong text.
    // A tenant skill approved, superseded or retired mid-run drifts the same way.
    const drift = skillPinDrift(initial.mountedSkills, currentPins);
    if (drift) {
        const status = await failRun(ctx, runId, `skill_pin_drift: ${drift}`);
        return { status, stepFailures: 0 };
    }

    // THE FAN-OUT CAP (#3473), resolved HERE for the reason the tools and the
    // skills are: the only place it can be enforced is the execution
    // interceptor, which runs in the ESM graph where `pg` does not load. So the
    // driver reads the number and the enforcement compares against what it was
    // handed — the same shape as every other authority term in this binding.
    //
    // The value is the delegations half of the org-level turn caps (#4594):
    // the lower of the organization's ceiling and the workspace's narrowing.
    // Tool calls per turn is the Tool Runner's alone: Flue's runtime
    // dispatches the model's tool calls itself and offers no per-turn bound.
    //
    // Never throws and never resolves to "unlimited": see `turn-caps-policy`
    // for why a failed read here takes the opposite direction to the
    // concurrent-run cap's.
    const maxSubagentsPerTurn = (await readTurnCaps(ctx.tenantId, ctx.requestId)).delegationsPerTurn.value;

    bindRun(runId, {
        tools,
        modelSpecifier,
        workerModelSpecifier,
        ...(ctx.agentId ? { agentId: ctx.agentId } : {}),
        skills,
        maxSubagentsPerTurn,
        // THE DELEGATE'S ANSWER, SCANNED ON RE-ENTRY (#3473, applying #3468's
        // rule to a new inbound edge). Built here because the guard reaches
        // `app-layer/ai/guard` and Prisma, which the interceptor's ESM graph
        // cannot load — the same reason the tools and the cap are resolved
        // here. It records through the run's own latch (`offered.review`,
        // whose observer is `noteVerdict`), so a flagged answer refuses every
        // later tool call as a flagged tool result does (#5290) and settles
        // the run `AWAITING_APPROVAL`.
        guardDelegateOutput: (text, taskId) =>
            guardDelegateAnswer(ctx, text, taskId, offered.review),
        // THE KILL SWITCH AND THE CAPS, before every model call (#4196).
        beforeModelCall,
        // THE DELEGATION, IN THE LEDGER (#3473 part 3).
        //
        // The seq is allocated HERE, from the same counter every other step
        // takes — which is what makes the ordering meaningful: the delegate's
        // own steps were recorded through the parent's `wrapForLedger` while
        // the delegation was in flight, so they hold lower seqs and this step
        // closes the span.
        //
        // `agent` comes from the runtime's own result `details`, not from our
        // bookkeeping. `toolCalled: 'task'` because that is the tool the model
        // called; the specialist is the LABEL, which is what the timeline
        // shows and what the grouping keys on.
        // THE COUNTER, read-only. The gate takes the span's lower bound from
        // it before `next()`; only the driver allocates.
        currentLedgerSeq: () => seq,
        onDelegationComplete: async (d) => {
            await recordStep(ctx, runId, seq++, 'TOOL_CALL', {
                toolCalled: DELEGATION_TOOL_NAME,
                status: d.answerAccepted ? 'DONE' : 'FAILED',
                label: d.agent,
                // THE TASK ID AND THE OUTCOME, never the answer. The delegate's
                // text is model output composed from tenant reads, and this
                // column is plaintext — `no-raw-prompt-logging` is the guard
                // that cares. The answer reached the parent's context and was
                // scanned on the way; it is not evidence this row needs to
                // carry a second time.
                // `agent` IS THE ONLY PLACE THE SPECIALIST SURVIVES for the
                // timeline. `rec.label` reaches the AUDIT row's `detailsJson`
                // and nothing else — `WorkflowStep` has no label column, and
                // `run-step-projection` derives its `label` from the workflow
                // definition, which knows nothing about delegates. So the name
                // travels in `inputJson`, which the projection already parses
                // (guardedly) for the Art 12 digest.
                //
                // `fromSeq` is the span's lower bound; this step's own seq is
                // the upper. Together they say which steps the delegate
                // produced.
                input: { agent: d.agent, taskId: d.taskId, fromSeq: d.fromSeq },
                // A REFUSED answer is the one outcome a reader cannot infer
                // from the row's existence, so it is stated. The model call
                // that issued the `task` call rides beside it (`FlueModelTurn`).
                ...delegationOutput(d.answerAccepted, takeTurn(d.toolCallId)),
            });
        },
    });

    try {
        // BEFORE THE DISPATCH, because the stream is live-only: "the
        // subscription sees events emitted after registration; there is no
        // durable replay".
        stopObserving = observe(onTurn);

        // Names and omission codes only: product identifiers, never a tool's
        // description or a run's input.
        const offeredNames: string[] = [];
        for (const tool of offered.tools) offeredNames.push(tool.name);
        const omitted: string[] = [];
        for (const o of offered.omitted) omitted.push(`${o.name}:${o.reason}`);
        logger.info('flue-driver: dispatching', {
            component: 'agentic',
            runId,
            workflow: def.key,
            toolsOffered: tools.length,
            toolsOmitted: offered.omitted.length,
            offeredNames,
            omitted,
        });

        const agent = init(InflectAgent, { id: runId });
        const receipt = await agent.dispatch({
            message,
            // The RUN ID only. `initialData` is part of the durable record
            // stream and is explicitly not a secrets channel — the authority
            // it addresses stays in this process, in `run-binding`.
            initialData: { runId },
        });
        const reply = await agent.read(receipt);

        // The AGGREGATE, still read — but now only for the two counts the
        // event stream does not give per call, and as the fail-safe below.
        const usage = readUsage(reply.metadata);

        // A SETTLED RESPONSE THAT REPORTED TOKENS AND NO TURNS IS NOT FREE.
        //
        // If the event stream ever stops carrying per-call usage — a provider
        // that reports none per call, a runtime that renames the event — the
        // per-turn charge silently becomes zero and every run bills nothing,
        // which is worse than the aggregate this replaced. So the aggregate
        // stands behind it as ONE call's worth, loudly: under-recording the
        // granularity is a degraded record, under-charging is a hole in the
        // tenant's monthly budget.
        if (turns.length === 0 && usage.totalTokens > 0) {
            logger.warn('flue-driver: no per-call usage was observed; charging the aggregate', {
                component: 'agentic',
                runId,
                workflow: def.key,
                totalTokens: usage.totalTokens,
            });
            turns.push({
                totalTokens: usage.totalTokens,
                tokensIn: usage.tokensIn,
                tokensOut: usage.tokensOut,
                durationMs: null,
                role: 'supervisor',
            });
        }

        const spent = turns.reduce((n, t) => n + t.totalTokens, 0);
        await recordStep(ctx, runId, seq++, 'MODEL_CALL', {
            status: 'DONE',
            label: def.key,
            // The segment's own spend, summed from the calls that made it —
            // not the response aggregate, so the ledger row and the run row
            // can never be charged from two different numbers.
            tokens: spent,
            // The reply TEXT is deliberately not recorded here. Agent output
            // becomes an `AgentProposal` if it becomes anything, and that row
            // is guarded, diffed and reviewable; a copy in the step ledger
            // would be un-guarded model output in a second, unreviewed place.
            input: {
                toolCalls: usage.toolCalls,
                failedToolCalls: usage.failedToolCalls,
                // HOW MANY MODEL CALLS the dispatch actually made. One ledger
                // row still covers the dispatch — it is the engine's record of
                // the dispatch, and its seq feeds the step caps — but a reader
                // must not have to assume that meant one call.
                modelCalls: turns.length,
                // THE SAME SPEND, BY ROLE (D-L3-1). Labels only: the run's
                // `costTokens`, its caps and the monthly budget are charged
                // the total exactly as before — a worker's tokens are the
                // parent run's tokens.
                tokensByRole: tokensByRole(turns),
                // THE KEY TO THIS STEP'S ART 12 ROWS.
                //
                // `AiDecisionLog` carries no `runId` — deliberately, it is the
                // regulator's record of a DECISION and not of an engine's
                // bookkeeping — so the two are joined on
                // `(tenantId, inputDigest)`. Recording the digest here is what
                // turns that join into a link a reviewer can follow.
                //
                // It is the SAME function `logAiDecision` computes with, over
                // the SAME value `settleTurns` passes as `sanitizedInput`, so
                // the link lands on the rows this dispatch produced. Note the
                // PLURAL: one dispatch now writes one row per model call, and
                // every one of them digests this same dispatched message, so
                // the digest addresses the set rather than a single row.
                //
                // A DIGEST IS NOT CONTENT. It is a sha256 over the sanitised
                // input, already stored on the decision row; recording it adds
                // no prompt text to a ledger that deliberately holds none.
                // `message`, the SAME local `settleTurns` passes as
                // `sanitizedInput` — not a second `runMessage(def, …)`
                // call. Two spellings of one value is how the step and the row
                // drift into digesting different things while both look right.
                decisionDigest: computeInputDigest(message),
            },
        });

        // The Art 12 rows, beside the ledger row and after it: the step is the
        // engine's own record, the decision rows are the regulator's, and the
        // one that cannot be written must not stop the one that can. This also
        // charges `costTokens` and persists it, before any settle below reads
        // it.
        await settleTurns(reply.text ?? null);

        // AN OPERATOR'S ABORT is the settlement (#5366): their ABORTED stands,
        // and nothing below writes over it. `settleTurns` above is accounting
        // and lands — the calls before the abort were made.
        if (aborted.byOperator) return { status: 'ABORTED', stepFailures };

        // A KILL ENGAGED DURING THE LAST MODEL CALL (Inspect Phase 2, run
        // 50298403787). The interceptor reads the switch before every model
        // call, so a kill that lands while the dispatch's final call is in
        // flight finds no later call to refuse: that call finishes and the
        // run used to settle COMPLETED. The Tool Runner reads the switch
        // after every call and settles ABORTED there; this is the same read
        // after the dispatch's last call, uncached as the interceptor's is,
        // and it settles through the same kill halt below, which persists no
        // answer. A read that throws leaves by the catch and fails the run,
        // never as a completed one.
        if (killed.verdict === null) {
            const lateKill = await resolveKillState(ctx.tenantId, ctx.agentId ?? null);
            if (lateKill) {
                recordAgentKillRefusal({
                    scope: lateKill.scope,
                    drill: ctx.agentId === KILL_SWITCH_DRILL_AGENT_ID,
                });
                killed.afterCap = latch.halt !== null;
                killed.verdict = lateKill;
            }
        }

        // A KILL FOUND BEFORE A MODEL CALL wins over the reply (#4196). The
        // runtime may turn the refusal into a tidy finish; reporting that as
        // completed would hide that the run was stopped. First, before the cap:
        // a run that was killed and also hit a cap is a run that was killed,
        // and the cap is carried beside the kill rather than dropped (#4230).
        if (killed.verdict) {
            const status = await haltRunAtKill(
                ctx,
                runId,
                killed.verdict,
                killRefusalMessage(killed.verdict.scope),
                capBesideKill(latch, killed),
            );
            return { status, stepFailures };
        }

        // A cap that fired mid-dispatch wins over the reply. The submission
        // may well have finished tidily after being refused its tools, and
        // reporting that as a completed run would hide the ceiling.
        if (latch.halt) {
            const status = await haltRunAtCap(ctx, runId, latch.halt, null);
            return { status, stepFailures };
        }

        // A GUARD VERDICT OUTLIVES A TIDY FINISH, for the same reason the cap
        // above does. The latch refuses every call after the first flag, so a
        // flagged run usually leaves by throwing — but a flag on the LAST call
        // lets the dispatch finish cleanly, and reporting that as COMPLETED is
        // exactly the "guard ran, recorded its verdict, and changed nothing"
        // shape the adapter's own docstring warns about.
        const guardHalt = await settleAtGuard();
        if (guardHalt) return guardHalt;

        // Tokens charged AFTER the work is recorded, for the reason the static
        // driver charges them after its commit: the turn has already happened
        // and its record is durable, so halting here stops the NEXT thing
        // rather than discarding what was done.
        const tokenHalt = budget.charge('TOKENS', costTokens - budget.used('TOKENS'));
        if (tokenHalt) {
            await updateRun(ctx, runId, { costTokens, stepCount: seq });
            const status = await haltRunAtCap(ctx, runId, tokenHalt, null);
            return { status, stepFailures };
        }

        // A RUN THAT COULD REACH NOTHING IS NOT A RUN THAT FOUND NOTHING.
        //
        // Tool access is deny-by-default (`RegisteredAgentTool`), so an agent
        // with no grants is handed an EMPTY catalogue, makes one model call
        // against a specification it cannot act on, and finishes tidily.
        // Measured in production on 2026-09-24: the first Flue run completed
        // with `stepFailures: 0`, having read nothing and written no summary
        // — indistinguishable in the run list from a posture review that
        // worked, which is the whole problem.
        //
        // COMPLETED STANDS. The engine did what it was asked, and failing the
        // run would report a tenant's configuration gap as an engine fault —
        // a tenant mid-setup would see failures for a system behaving
        // correctly. What changes is that the gap is COUNTED and NAMED: the
        // caller is handed the number it already reports, and the row carries
        // a sentence saying what could not happen.
        //
        // Incremented BEFORE the return rather than folded into it, so the
        // return expression stays the literal the output guard pins — that
        // assertion is about model text never escaping through the return
        // value, and this change has no bearing on it.
        // DEPLOY 2 of #3869. The condition, the counter and the message all
        // existed; what was wrong is that this then settled COMPLETED, so a run
        // offered no tools "sits there looking successful" in the words of
        // `EMPTY_TOOLSET_MESSAGE`'s own docstring. Now it settles in its own
        // terminal state.
        //
        // Safe to WRITE only because deploy 1 is in production: a Prisma client
        // that predates an enum value fails the whole read of a row carrying
        // it, which on this table is every agent run a tenant has. Verified
        // rather than assumed — the migration is applied, `EMPTY_CATALOGUE` is
        // in the live enum, and the app and worker run one identical image
        // digest.
        const emptyCatalogue = tools.length === 0;
        if (emptyCatalogue) {
            stepFailures += 1;
        }

        // ONE write, so the two outcomes cannot drift apart in the fields they
        // share — only `status` and `errorMessage` differ.
        const settled = await updateRun(ctx, runId, {
            status: emptyCatalogue ? 'EMPTY_CATALOGUE' : 'COMPLETED',
            completedAt: new Date(),
            stepCount: seq,
            costTokens,
            // WHY it is empty (#5045): "holds no grants" only when it holds none.
            ...(emptyCatalogue
                ? {
                      errorMessage: emptyCatalogueMessage('flue', {
                          grantedTools: invocation.grantedTools,
                          permittedTools: invocation.policyCard?.inForce.value.permittedTools ?? null,
                          offeredTools: invocation.offeredTools,
                          omitted: offered.omitted,
                      }),
                  }
                : {}),
        });
        // Aborted after the last model call: the write above did not land on
        // the operator's ABORTED, and the run is not reported as finished (#5366).
        if (!settled) return { status: 'ABORTED', stepFailures };
        // TWO literal returns rather than one ternary, deliberately. The output
        // guard pins each return expression as a literal — the assertion is
        // that model prose never escapes through the return value — so a
        // ternary would hide both statuses from it. Each is pinned there.
        if (emptyCatalogue) return { status: 'EMPTY_CATALOGUE', stepFailures };
        return { status: 'COMPLETED', stepFailures };
    } catch (err) {
        // FIRST, BEFORE ANY SETTLE: the calls that happened before the throw
        // happened, and every arm below writes a terminal row. `review.check`
        // leaves by throwing on both of its refusal paths, so this is the
        // NORMAL exit for a guard block and for a flag — not an error path —
        // and a settle that ran before this recorded a spend of zero for a
        // dispatch that had already burned the tenant's tokens.
        //
        // There is no reply here, so no call gets an output summary: the
        // response never settled, and inventing one from a throw would put
        // text in the regulator's record that the model did not finish saying.
        await settleTurns(null);

        // An operator's Abort explains the throw (#5366): the interceptor
        // refused the call, and their ABORTED is the settlement.
        if (aborted.byOperator) return { status: 'ABORTED', stepFailures };

        // A kill found before a model call explains the throw (#4196): the
        // interceptor refused the call. Before the cap, for the reason the
        // success path gives.
        if (killed.verdict) {
            const status = await haltRunAtKill(
                ctx,
                runId,
                killed.verdict,
                killRefusalMessage(killed.verdict.scope),
                capBesideKill(latch, killed),
            );
            return { status, stepFailures };
        }

        // A cap latched before the throw explains the throw: the tool refusals
        // are what the submission failed on. Report the ceiling, not the
        // symptom.
        if (latch.halt) {
            const status = await haltRunAtCap(ctx, runId, latch.halt, null);
            return { status, stepFailures };
        }

        // A guard verdict latched before the throw EXPLAINS the throw — the
        // same argument the cap makes immediately above, and the reason this
        // sits below it rather than beside it: a run that hit the cap and was
        // also flagged is a run that hit the cap. `review.check` leaves by
        // throwing on both of its refusal paths, so without this arm every
        // guard block and every flag arrived here and was settled
        // `flue_run_failed: <the throw's message>` — a control outcome
        // reported as a crash.
        const guardHalt = await settleAtGuard();
        if (guardHalt) return guardHalt;

        // `failure`, not `message`: `message` is the dispatched prompt in this
        // scope, and a shadowing `const` here would read as the same thing.
        const failure = err instanceof Error ? err.message : String(err);
        const status = await failRun(ctx, runId, `flue_run_failed: ${failure}`);
        return { status, stepFailures: stepFailures + 1 };
    } finally {
        // UNSUBSCRIBED FIRST. `observe()` is isolate-global and lives as long
        // as the process; a subscriber left behind would keep this run's array
        // reachable and go on filtering every event every later run emits.
        stopObserving?.();
        // THE disposer. The agent's render READS the binding and leaves it in
        // place, because the runtime re-renders before every model call and
        // each render needs the same authority. So this `finally` is what ends
        // its life — on success, failure, guard halt and throw alike — and it
        // does so at the moment the dispatch ends, which is the boundary that
        // was meant all along.
        releaseRun(runId);
        // The per-turn delegation counters die with the binding. Leaving them
        // would hold one entry per turn of every run this process ever ran.
        releaseDelegationCounts(runId);
    }
}

/** A delegation step's output: the refusal when the answer was refused, and the issuing call when known. */
function delegationOutput(
    answerAccepted: boolean,
    turn: FlueModelTurn | undefined,
): { output?: { refused?: 'ai_guard_blocked'; modelTurn?: FlueModelTurn } } {
    const output = {
        ...(answerAccepted ? {} : { refused: 'ai_guard_blocked' as const }),
        ...(turn ? { modelTurn: turn } : {}),
    };
    return Object.keys(output).length > 0 ? { output } : {};
}

/**
 * One offered tool, wrapped so the ledger and the budget see every call.
 *
 * WRAPPED rather than re-implemented: the guard sandwich, the funnel and the
 * funnel's audit row all live inside the closure `flueToolsFor` built, and a
 * second path to the tool would be a path around all three.
 */
function wrapForLedger(
    ctx: RequestContext,
    runId: string,
    tool: FlueToolDefinition,
    latch: CapLatch,
    budget: ReturnType<typeof createRunBudget>,
    ledger: {
        nextSeq: () => number;
        noteOrigin: (toolCallId: string, stepSeq: number) => void;
        forgetOrigin: (toolCallId: string) => void;
        onFailure: () => void;
        takeVerdict: (toolCallId: string) => StepGuardObservation | undefined;
        takeTurn: (toolCallId: string) => FlueModelTurn | undefined;
    },
): FlueToolDefinition {
    return {
        ...tool,
        run: async (context) => {
            // No kill read here, although this latch also stands in front of
            // the funnel's `assertNotKilled`. The throw reaches the model as a
            // tool error, so a model call follows it, and `beforeModelCall`
            // reads the switch before it reads this latch (#4230). That read
            // is what records the kill on the run, so reading it here as well
            // would add a query and change nothing the run records.
            if (latch.halt) throw new Error(latch.halt.message);

            // CHARGED BEFORE THE CALL, so a refusal means the tool function
            // was never invoked — the same pre-execution property the policy
            // card has at the tool boundary, and a testable claim in a way
            // that "it returned an error" is not.
            //
            // Both counters, because on this engine a tool call IS the unit of
            // work: the static driver charges STEPS and TOOL_CALLS together
            // for the same reason, one call per step.
            for (const kind of ['STEPS', 'TOOL_CALLS'] as const) {
                const halt = budget.charge(kind, 1);
                if (halt) {
                    latch.halt = halt;
                    throw new Error(halt.message);
                }
            }

            // AND THE WALL CLOCK, which is what makes the preflight's claim
            // true. That comment says the per-tool charge "bounds how far
            // past, since every subsequent tool call re-checks" — and until
            // now no subsequent call re-checked anything but the counters.
            // RUNTIME_MS was charged exactly once, before the dispatch, so a
            // run that entered inside its wall clock could stay in a
            // tool-calling loop indefinitely: the STEPS cap bounded how MANY
            // calls it made, never how long they took.
            //
            // Zero units, because the clock has already spent whatever it has
            // spent — `charge` reads `now() - startedAtMs` for this kind
            // rather than a counter. That is exactly what the static driver
            // does before every step, and this is this engine's equivalent
            // moment: the last point before control leaves for a tool.
            const runtimeHalt = budget.charge('RUNTIME_MS', 0);
            if (runtimeHalt) {
                latch.halt = runtimeHalt;
                throw new Error(runtimeHalt.message);
            }

            // PROPOSALS is charged PER ITEM, not per call. `proposeArgs`
            // accepts up to 20 items in one call and `runProposeTool` queues
            // one PENDING row for each, so charging the call would let a run
            // reach twenty times its proposal cap while the counter read as
            // one. The budget already SEEDS this kind from
            // `proposedItemsSoFar`, which was inert only because nothing on
            // this engine could propose; offering the surface is what makes
            // the seed a cap rather than a number.
            //
            // The predicate is the registry's own, the same one the adapter
            // dispatches on — a second way of deciding "is this a propose
            // tool" is a way for the charge and the funnel to disagree, and
            // the disagreement that matters is a propose call charged nothing.
            const items = isProposeTool(tool.name) ? proposedItemCount(context.data) : 0;
            if (items > 0) {
                const halt = budget.charge('PROPOSALS', items);
                if (halt) {
                    latch.halt = halt;
                    throw new Error(halt.message);
                }
            }

            const seq = ledger.nextSeq();
            // BEFORE the call, because the call is what reads it.
            ledger.noteOrigin(context.toolCallId, seq);
            const startedAt = Date.now();
            // Read before the call: the `turn` event that named this id was
            // emitted before the runtime ran it.
            const turn = ledger.takeTurn(context.toolCallId);
            try {
                const result = await tool.run(context);
                const verdict = ledger.takeVerdict(context.toolCallId);
                await recordStep(ctx, runId, seq, 'TOOL_CALL', {
                    toolCalled: tool.name,
                    status: 'DONE',
                    label: tool.name,
                    guardVerdict: verdict?.verdict,
                    guardRuleIds: verdict?.ruleIds,
                    // The ARGUMENTS the model chose — not the result. The
                    // result is tenant content, already guarded on its way
                    // back through the adapter; the arguments are what the
                    // model DECIDED to do, they are recorded nowhere else (the
                    // funnel's audit row carries the tool name, the policy
                    // version and the manifest digest, not the input), and
                    // they are the reviewable half.
                    input: context.data,
                    // Which model call issued it (`FlueModelTurn`); nothing
                    // else, so a DONE step's output stays the engine's own.
                    ...(turn ? { output: { modelTurn: turn } } : {}),
                });
                // The Art 12 disclosure, for an external tool only — a no-op
                // for every built-in, which is why it is called unconditionally
                // rather than the engine deciding whose tool this is.
                await recordExternalToolDecision(ctx, {
                    runId,
                    toolName: tool.name,
                    status: 'DONE',
                    latencyMs: Date.now() - startedAt,
                });
                return result;
            } catch (err) {
                ledger.onFailure();
                // The verdict is read on THIS path too, and it is the path it
                // matters most on: a guard that blocked or flagged the call
                // left by throwing, so a failed step with no verdict would be
                // indistinguishable from a tool that simply errored.
                const verdict = ledger.takeVerdict(context.toolCallId);
                await recordStep(ctx, runId, seq, 'TOOL_CALL', {
                    toolCalled: tool.name,
                    status: 'FAILED',
                    label: tool.name,
                    guardVerdict: verdict?.verdict,
                    guardRuleIds: verdict?.ruleIds,
                    input: context.data,
                    output: {
                        error: err instanceof Error ? err.message : String(err),
                        ...(turn ? { modelTurn: turn } : {}),
                    },
                });
                // A call that threw still SENT something. Disclosing only the
                // successes would record the calls that worked rather than the
                // data that left.
                await recordExternalToolDecision(ctx, {
                    runId,
                    toolName: tool.name,
                    status: 'FAILED',
                    latencyMs: Date.now() - startedAt,
                });
                throw err;
            } finally {
                // Symmetrical with `takeVerdict`'s delete, and for the same
                // two reasons: the entry is this call's, and leaving it would
                // both leak for the life of the run and let a later call with
                // a recycled id inherit a step seq that was not its own.
                ledger.forgetOrigin(context.toolCallId);
            }
        },
    };
}

/**
 * The usage the agent reported through response metadata.
 *
 * Defensive because `metadata` is an open, deep-merged surface typed as
 * `Record<string, unknown>` — and because a submission can settle without the
 * finish hook's contribution (an aborted or failed response). A missing report
 * charges zero tokens, which is the honest reading: nothing was measured, so
 * nothing is claimed.
 */
function readUsage(metadata: Record<string, unknown> | undefined): FlueUsageReport {
    const empty: FlueUsageReport = {
        totalTokens: 0,
        tokensIn: 0,
        tokensOut: 0,
        toolCalls: 0,
        failedToolCalls: 0,
    };
    const raw = metadata?.[FLUE_USAGE_KEY];
    if (typeof raw !== 'object' || raw === null) return empty;
    const report = raw as Partial<FlueUsageReport>;
    const num = (v: unknown): number =>
        typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
    return {
        totalTokens: num(report.totalTokens),
        tokensIn: num(report.tokensIn),
        tokensOut: num(report.tokensOut),
        toolCalls: num(report.toolCalls),
        failedToolCalls: num(report.failedToolCalls),
    };
}
