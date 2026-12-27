/**
 * THE TOOL RUNNER ENGINE'S TOOLS (Step 2b of `docs/claude-tool-runner-design.md`).
 *
 * One runnable tool per tool the run may use, built over the engine-neutral core
 * (`offerToolSet` → `runGuardedTool`), so this engine is offered exactly what
 * Flue is offered and every call goes through the same funnel. Each tool's
 * `run`, in order:
 *
 *   1. refuses if the run has already stopped (a cap, a kill or a guard verdict
 *      latched), so a call the runner starts after a stop never reaches the
 *      funnel;
 *   2. waits for the previous call of this run to finish. The runner starts
 *      every tool call of a turn at once (`Promise.all`), and
 *      `disable_parallel_tool_use` is a request to the model, not a guarantee,
 *      so this queue is what keeps the TOOL_CALL order, the cap charging and the
 *      guard latch exact;
 *   3. charges STEPS, then admits the call against the turn's tool-call cap
 *      (#4594): a call past it is refused with a tool error naming the cap and
 *      recorded as a FAILED TOOL_CALL step, `TOOL_CALLS_PER_TURN_EXCEEDED`, and
 *      the funnel is never asked. Then TOOL_CALLS, the wall clock, and
 *      PROPOSALS per item, BEFORE the call, as Flue's ledger wrapper does: a
 *      refused charge means the funnel was never asked;
 *   4. calls the guarded tool, which runs the egress scan on the arguments, the
 *      funnel (which validates the arguments against the tool's own
 *      `argsSchema`, after its gate) and the scans on the result;
 *   5. writes the TOOL_CALL step, with the guard's verdict and the arguments;
 *   6. reads the kill switch once the call is done, so a kill engaged while it
 *      ran stops the run before the next model call is sent.
 *
 * The arguments are checked here for SHAPE only (an object), and validated by
 * the funnel against the tool's `argsSchema`: one catalogue, one validator, and
 * nothing runs ahead of the funnel's gate.
 *
 * The runnable tool is a plain object of the SDK's type, so this file loads no
 * `@anthropic-ai/*` package (`local/anthropic-client-single-seam`).
 */
import type { BetaRunnableTool, BetaToolRunContext } from '@anthropic-ai/sdk/lib/tools/BetaRunnableTool';
import type { BetaToolUnion } from '@anthropic-ai/sdk/resources/beta/messages/messages';

import type { RequestContext } from '@/app-layer/types';
import { SerialQueue, type CallCheckpointHooks } from '@/lib/agentic/engine-tools/serial-queue';
import { recordStep } from '@/lib/agentic/drivers/step-recorder';
import {
    asToolArgs,
    offerToolSet,
    type OfferedTool,
    type OfferedToolSet,
    type ReviewLatch,
    type StepGuardObservation,
} from '@/lib/agentic/engine-tools';
import { evaluateFanOut, type FanOutVerdict } from '@/lib/agentic/subagent-fanout';
import { inSpan, startToolCallSpan } from '@/lib/agentic/gen-ai-spans';
import { recordExternalToolDecision } from '@/lib/agentic/flue/tool-decision';
import type { RunBudget, RunCapHalt } from '@/lib/agentic/run-caps';
import {
    TOOL_CALLS_PER_TURN_EXCEEDED,
    evaluateToolCallsPerTurn,
    toolCallsPerTurnRefusalMessage,
    type ToolCallsPerTurnVerdict,
} from '@/lib/agentic/turn-caps';
import type { McpInvocation } from '@/lib/mcp/authorize';
import type { CodeExecutionBinding } from '@/lib/agentic/code-execution/binding-types';
import { CODE_STEP_OUTPUT_KEY, RUN_CODE_STEP_TOOL } from '@/lib/agentic/code-execution/code-step-view';
import type { MemoryRecallBinding } from '@/lib/agentic/memory/recall-binding-types';
import { isProposeTool, proposedItemCount } from '@/lib/mcp/tools/propose-tools';
import { readCallProposals, type ParkTarget } from '@/lib/agentic/drivers/deferral-store';

import { HELD_BEHIND_DEFERRAL_MESSAGE } from './transcript';

/** A deferred call carrying more than one item (Step 2f): refused before the funnel. */
export const DEFERRED_CALL_ONE_ITEM = 'DEFERRED_CALL_ONE_ITEM';

/** What the model reads when a deferred call carried more than one item. */
export function deferredCallOneItemMessage(tool: string, items: number): string {
    return (
        `${DEFERRED_CALL_ONE_ITEM}: a call to ${tool} waits for a person, so it carries exactly one item; this one ` +
        `carried ${items}. Nothing was proposed. Call it again with one item.`
    );
}

/** This engine's name in every guard source its tool calls write. */
export const TOOL_RUNNER_GUARD_SOURCE = 'tool-runner';

/**
 * The guard source prefix of one inline sub-agent's calls (Step 2e, #4594):
 * `tool-runner-subagent.<name>`, so its rows read
 * `tool-runner-subagent.risk_analyst-tool-args:list_risks:toolu_…`. They still
 * begin with the engine's name, and because the name pattern admits no `-`,
 * `:` or `.`, the name ends exactly at the first `-tool-`.
 */
export function subagentGuardSource(name: string): string {
    return `${TOOL_RUNNER_GUARD_SOURCE}-subagent.${name}`;
}

/** Why the run stopped, latched by whichever check found it first. */
export type RunStop =
    | { readonly kind: 'CAP'; readonly halt: RunCapHalt }
    | { readonly kind: 'KILL' }
    | { readonly kind: 'OPERATOR_ABORT' }
    /** The agent's circuit breaker read OPEN, or could not be read (Step 2e). */
    | { readonly kind: 'BREAKER' }
    | { readonly kind: 'GUARD' }
    /**
     * A compaction found an activated skill whose text no longer hashes to the
     * run's pin (Step 2g): the run stops rather than re-teach it.
     */
    | { readonly kind: 'SKILL_PIN_MISMATCH' }
    /**
     * A call to a tool the version names in `deferredToolNames` queued its one
     * proposal (Step 2f): the run parks until a person decides it. The lowest
     * stop: every other one outranks it at settlement.
     */
    | { readonly kind: 'DEFER' };

/**
 * A deferred call, latched: what the run parks on (Step 2f). Its target is the
 * proposal the call queued, or (canvas 5.1) the flow checkpoint the engine's
 * `checkpoint` tool reached.
 */
export interface LatchedDeferral {
    readonly target: ParkTarget;
    /** The model's `tool_use` id: the slot the decision fills at the resume. */
    readonly toolUseId: string;
    /** The deferred call's TOOL_CALL seq. */
    readonly stepSeq: number;
    readonly toolCalled: string;
}

/** What a run's tools share with the loop that drives them. */
export interface ToolRunBinding {
    readonly ctx: RequestContext;
    readonly runId: string;
    readonly budget: RunBudget;
    /** The next ledger seq. The loop's MODEL_CALL steps take from the same counter. */
    nextSeq(): number;
    /** The seq the next step will take, without taking it: a delegation's span starts here. */
    peekSeq(): number;
    /**
     * The inline sub-agent whose loop these tools serve (Step 2e), or null for
     * the parent. Every step they record carries it.
     */
    readonly subagent: string | null;
    /** The latched stop, or null while the run may go on. */
    stopped(): RunStop | null;
    /** Latch a cap halt and abort the request in flight, if any. */
    stopAtCap(halt: RunCapHalt): void;
    /**
     * Read the kill switch, and the run's status for an operator's Abort
     * (#5366); latch and abort when either has stopped the run.
     */
    checkKill(): Promise<boolean>;
    /**
     * Read the agent's circuit breaker, uncached (Step 2e); latch and abort
     * when it reads OPEN or cannot be read. A delegation asks it, and the loop
     * body asks it before every model call, in both loops.
     */
    checkBreaker(): Promise<boolean>;
    /** The guard's verdict for one call, taken (removed) once its step is written. */
    takeVerdict(toolCallId: string): StepGuardObservation | undefined;
    /** Which step a propose call belongs to, so its proposals name it. Per run, keyed by call. */
    noteOrigin(toolCallId: string, stepSeq: number): void;
    originOf(toolCallId: string): number | undefined;
    forgetOrigin(toolCallId: string): void;
    onFailure(): void;
    /**
     * Admit one tool call against the current turn's tool-call cap (#4594),
     * counted on the way in: an admitted call counts, a refused one does not.
     * Every tool the run offers asks it, the engine's own included.
     */
    admitToolCall(): ToolCallsPerTurnVerdict;
    /**
     * The propose tools whose calls WAIT FOR A PERSON (Step 2f): the version's
     * `deferredToolNames` for the parent, and empty for a sub-agent, whose loop
     * cannot park (`SUBAGENT_TOOL_DEFERRED` keeps a child from naming one).
     */
    readonly deferredTools: ReadonlySet<string>;
    /** Latch the deferral a call made, and abort the request in flight: no request leaves after it. */
    latchDeferral(deferral: LatchedDeferral): void;
}

/**
 * How many tool calls each turn has made, for one segment (#4594).
 *
 * Keyed by the LOOP and its turn number, so a sub-agent's loop (a later step)
 * counts its own turns without touching the parent's. A segment builds one and
 * drops it with the segment: a resumed run starts its turns afresh, as the
 * model's own turns do.
 */
export class TurnCallCounter {
    private readonly made = new Map<string, number>();

    private readonly delegated = new Map<string, number>();

    constructor(private readonly cap: number) {}

    admit(loop: string, turn: number): ToolCallsPerTurnVerdict {
        const key = `${loop}:${turn}`;
        const verdict = evaluateToolCallsPerTurn({ cap: this.cap, madeThisTurn: this.made.get(key) ?? 0 });
        if (verdict.allowed) this.made.set(key, verdict.madeThisTurn + 1);
        return verdict;
    }

    /**
     * Admit one delegation against the turn's delegation cap (Step 2e), counted
     * on the way in like a tool call: an admitted delegation counts, a refused
     * one does not. Only the parent delegates, so only its turns are keyed here.
     */
    admitDelegation(loop: string, turn: number, cap: number): FanOutVerdict {
        const key = `${loop}:${turn}`;
        const verdict = evaluateFanOut({ cap, delegatedThisTurn: this.delegated.get(key) ?? 0 });
        if (verdict.allowed) this.delegated.set(key, verdict.delegatedThisTurn + 1);
        return verdict;
    }
}

/**
 * Refuse a call past the turn's tool-call cap: one FAILED TOOL_CALL step naming
 * the refusal and the cap, and the error the model reads. The caller has
 * already charged its STEPS, as every recorded step is charged; nothing else
 * is charged and the funnel is never asked.
 */
export async function refuseOverTurnCap(
    binding: ToolRunBinding,
    toolName: string,
    verdict: ToolCallsPerTurnVerdict,
    input?: Record<string, unknown>,
): Promise<never> {
    const seq = binding.nextSeq();
    binding.onFailure();
    await recordStep(binding.ctx, binding.runId, seq, 'TOOL_CALL', {
        toolCalled: toolName,
        status: 'FAILED',
        label: toolName,
        ...(input ? { input } : {}),
        output: { refused: TOOL_CALLS_PER_TURN_EXCEEDED, cap: verdict.cap, madeThisTurn: verdict.madeThisTurn },
        ...subagentOf(binding),
    });
    throw new Error(toolCallsPerTurnRefusalMessage(verdict));
}

/** The ledger label of a step a binding records: the sub-agent's name, or nothing for the parent. */
export function subagentOf(binding: Pick<ToolRunBinding, 'subagent'>): { subagent?: string } {
    return binding.subagent === null ? {} : { subagent: binding.subagent };
}

/** The message a tool call gets when the run has already stopped. */
export function stoppedMessage(stop: RunStop): string {
    switch (stop.kind) {
        case 'CAP':
            return stop.halt.message;
        case 'KILL':
            return 'This run was stopped by a kill switch.';
        case 'OPERATOR_ABORT':
            return 'This run was aborted by an operator.';
        case 'BREAKER':
            return 'This agent is stopped: its circuit breaker is latched open.';
        case 'GUARD':
            return 'This run is stopped for review by the AI guard.';
        case 'SKILL_PIN_MISMATCH':
            return 'This run is stopped: a skill it activated no longer matches the version it was pinned to.';
        case 'DEFER':
            return HELD_BEHIND_DEFERRAL_MESSAGE;
    }
}

/**
 * Put one offered tool in the runner's shape, or `null` when its input schema is
 * not a JSON Schema object (recorded as `UNCONVERTIBLE_SCHEMA` by the core).
 */
function runnableToolFor(
    offered: OfferedTool,
    binding: ToolRunBinding,
    queue: SerialQueue,
    code: CodeExecutionBinding | undefined,
    memory: MemoryRecallBinding | undefined,
): BetaRunnableTool<Record<string, unknown>> | null {
    const schema = offered.tool.inputSchema;
    if (schema?.type !== 'object') return null;
    const name = offered.tool.name;
    return {
        type: 'custom',
        name,
        description: offered.tool.description,
        input_schema: schema as { type: 'object'; [key: string]: unknown },
        parse: (content: unknown) => asToolArgs(content),
        run: (args: Record<string, unknown>, context?: BetaToolRunContext) =>
            queue.run(
                // The span opens when the call's turn comes, so the wait for the
                // calls before it is not counted as this tool's time.
                () =>
                    inSpan(startToolCallSpan({ runId: binding.runId, tool: name }), () =>
                        ledgeredCall(offered, binding, args, context?.toolUse.id ?? `${name}:unidentified`, code, memory),
                    ),
                context?.toolUse.id,
            ),
    };
}

/** One tool call, charged, guarded, funnelled and recorded. */
async function ledgeredCall(
    offered: OfferedTool,
    binding: ToolRunBinding,
    args: Record<string, unknown>,
    toolCallId: string,
    /** The run's code execution, when it carries one: the source of a `run_code` step's output. */
    code?: CodeExecutionBinding,
    /** The run's agent memory, when it carries one: the source of a `recall_memory` step's ids. */
    memory?: MemoryRecallBinding,
): Promise<string> {
    const { ctx, runId, budget } = binding;
    const name = offered.tool.name;

    const before = binding.stopped();
    if (before) throw new Error(stoppedMessage(before));

    const stepHalt = budget.charge('STEPS', 1);
    if (stepHalt) {
        binding.stopAtCap(stepHalt);
        throw new Error(stepHalt.message);
    }
    // A DEFERRED CALL CARRIES ONE ITEM (Step 2f): one decision on one screen,
    // and one answer to the run. More is refused here, before the funnel,
    // charged the one STEPS above and recorded as a FAILED step, so the model
    // can call again with one.
    const deferred = binding.deferredTools.has(name);
    if (deferred) {
        const items = proposedItemCount(args);
        if (items !== 1) {
            binding.onFailure();
            await recordStep(ctx, runId, binding.nextSeq(), 'TOOL_CALL', {
                toolCalled: name,
                status: 'FAILED',
                label: name,
                input: args,
                output: { refused: DEFERRED_CALL_ONE_ITEM, items },
                ...subagentOf(binding),
            });
            throw new Error(deferredCallOneItemMessage(name, items));
        }
    }
    // Past the turn's tool-call cap: refused here, before the funnel is asked
    // and before any other allowance is charged.
    const turn = binding.admitToolCall();
    if (!turn.allowed) return refuseOverTurnCap(binding, name, turn, args);
    const callHalt = budget.charge('TOOL_CALLS', 1);
    if (callHalt) {
        binding.stopAtCap(callHalt);
        throw new Error(callHalt.message);
    }
    const runtimeHalt = budget.charge('RUNTIME_MS', 0);
    if (runtimeHalt) {
        binding.stopAtCap(runtimeHalt);
        throw new Error(runtimeHalt.message);
    }
    const items = isProposeTool(name) ? proposedItemCount(args) : 0;
    if (items > 0) {
        const halt = budget.charge('PROPOSALS', items);
        if (halt) {
            binding.stopAtCap(halt);
            throw new Error(halt.message);
        }
    }

    const seq = binding.nextSeq();
    binding.noteOrigin(toolCallId, seq);
    const startedAt = Date.now();
    try {
        const result = await offered.run(args, toolCallId);
        const verdict = binding.takeVerdict(toolCallId);
        const codeOutput = name === RUN_CODE_STEP_TOOL ? code?.takeReleasedResult(toolCallId) : undefined;
        // `recall_memory` (agent memory, Step 5): the ids of the memories the
        // guard let through, never their text. The run's limit is counted from
        // them, also by a later segment of this run.
        const recalled = memory && name === memory.tool.name ? memory.takeRecalled(toolCallId) : undefined;
        // THE WAIT (Step 2f): a deferred call that queued its one proposal
        // waits for it. One the funnel refused threw above; one the proposal
        // guard quarantined is never reviewed, so nothing waits on it and the
        // run goes on as for any propose call.
        let waitOn: string | null = null;
        if (deferred) {
            const queued = await readCallProposals(ctx, runId, seq);
            if (queued.length === 1 && queued[0].status === 'PENDING') waitOn = queued[0].id;
        }
        await recordStep(ctx, runId, seq, 'TOOL_CALL', {
            toolCalled: name,
            status: 'DONE',
            label: name,
            guardVerdict: verdict?.verdict,
            guardRuleIds: verdict?.ruleIds,
            // The arguments the model chose, never the result: the result is
            // tenant content, already guarded on its way to the model. ONE
            // exception, `run_code` (agent code execution, Step 5): its output
            // is what the program printed and the files it left, which the run
            // page exists to show. Recorded only as the guard let it through
            // (`takeReleasedResult`), encrypted at rest like every step payload.
            input: args,
            ...(waitOn ? { output: { deferred: true, proposalId: waitOn } } : {}),
            ...(codeOutput ? { output: { [CODE_STEP_OUTPUT_KEY]: codeOutput } } : {}),
            ...(recalled ? { output: recalled } : {}),
            ...subagentOf(binding),
        });
        await recordExternalToolDecision(ctx, { runId, toolName: name, status: 'DONE', latencyMs: Date.now() - startedAt });
        // Latched after the step is in the ledger: no request leaves after it,
        // and a later call of this turn is held, not run.
        if (waitOn) {
            binding.latchDeferral({
                target: { kind: 'PROPOSAL', proposalId: waitOn },
                toolUseId: toolCallId,
                stepSeq: seq,
                toolCalled: name,
            });
        }
        return result;
    } catch (err) {
        binding.onFailure();
        const verdict = binding.takeVerdict(toolCallId);
        await recordStep(ctx, runId, seq, 'TOOL_CALL', {
            toolCalled: name,
            status: 'FAILED',
            label: name,
            guardVerdict: verdict?.verdict,
            guardRuleIds: verdict?.ruleIds,
            input: args,
            output: { error: err instanceof Error ? err.message : String(err) },
            ...subagentOf(binding),
        });
        await recordExternalToolDecision(ctx, { runId, toolName: name, status: 'FAILED', latencyMs: Date.now() - startedAt });
        throw err;
    } finally {
        binding.forgetOrigin(toolCallId);
        // A kill engaged, or an operator's Abort, while this call ran stops the
        // run here, before the runner sends the next model call.
        await binding.checkKill();
    }
}

/** A tool the transcript names that the run no longer holds at its resume (Step 2f). */
export const TOOL_WITHDRAWN_DURING_WAIT = 'TOOL_WITHDRAWN_DURING_WAIT';

/** What the model reads when it calls a tool withdrawn while the run waited for a person. */
export const TOOL_WITHDRAWN_DURING_WAIT_MESSAGE =
    'This tool was withdrawn from this agent while the run waited for a person, so the call was refused.';

/**
 * A tool the checkpoint names that the run no longer holds when it CONTINUES
 * after an interrupted attempt (#5854 item 3): the sibling of
 * `TOOL_WITHDRAWN_DURING_WAIT`, for a gap nobody waited through.
 */
export const TOOL_WITHDRAWN_BEFORE_CONTINUATION = 'TOOL_WITHDRAWN_BEFORE_CONTINUATION';

/** What the model reads when it calls a tool withdrawn while the run was interrupted. */
export const TOOL_WITHDRAWN_BEFORE_CONTINUATION_MESSAGE =
    'This tool was withdrawn from this agent while the run was interrupted, so the call was refused.';

/** Why a stored tool the new offer no longer carries refuses, and what the model reads. */
export interface WithdrawnToolRefusal {
    readonly code: string;
    readonly message: string;
}

/** The refusal of a resumed segment (Step 2f), the default. */
export const WITHDRAWN_DURING_WAIT: WithdrawnToolRefusal = {
    code: TOOL_WITHDRAWN_DURING_WAIT,
    message: TOOL_WITHDRAWN_DURING_WAIT_MESSAGE,
};

/** The refusal of a continued segment (#5854 item 3). */
export const WITHDRAWN_BEFORE_CONTINUATION: WithdrawnToolRefusal = {
    code: TOOL_WITHDRAWN_BEFORE_CONTINUATION,
    message: TOOL_WITHDRAWN_BEFORE_CONTINUATION_MESSAGE,
};

/**
 * THE TOOLS OF A RESUMED SEGMENT (Step 2f, "4. Who decides", step 4).
 *
 * The request sends the transcript's tool DEFINITIONS as stored, so the prefix a
 * thinking block's signature binds is unchanged; each takes its runnable from
 * the offer just re-resolved for this segment, by name. A name the new offer no
 * longer carries gets a runnable that REFUSES (`TOOL_WITHDRAWN_DURING_WAIT`, a
 * FAILED TOOL_CALL step, charged one STEPS as every recorded step is), and a
 * tool the new offer adds is not added: the list is the stored one. Authority
 * only narrows across the wait.
 */
export function resumedToolsFor(
    stored: readonly BetaToolUnion[],
    offered: readonly BetaRunnableTool[],
    binding: ToolRunBinding,
    queue: SerialQueue,
    /**
     * How a withdrawn tool refuses: the deferral's wait by default, or a
     * continued segment's interruption (#5854 item 3). The same rule either
     * way: authority only narrows.
     */
    refusal: WithdrawnToolRefusal = WITHDRAWN_DURING_WAIT,
): BetaRunnableTool[] {
    const byName = new Map(offered.map((t) => [t.name, t]));
    return stored.map((definition) => {
        const name = (definition as { name?: unknown }).name;
        const runnable = typeof name === 'string' ? byName.get(name) : undefined;
        // The stored definition's own fields, in their stored order, and the
        // functions beside them: `JSON.stringify` sends exactly the stored bytes.
        if (runnable) {
            return { ...definition, parse: runnable.parse, run: runnable.run } as unknown as BetaRunnableTool;
        }
        const label = typeof name === 'string' ? name : 'unnamed-tool';
        return {
            ...definition,
            parse: (content: unknown) => asToolArgs(content),
            run: (_args: unknown, context?: BetaToolRunContext) =>
                queue.run(() => inSpan(startToolCallSpan({ runId: binding.runId, tool: label }), async () => {
                    const halt = binding.budget.charge('STEPS', 1);
                    if (halt) {
                        binding.stopAtCap(halt);
                        throw new Error(halt.message);
                    }
                    binding.onFailure();
                    await recordStep(binding.ctx, binding.runId, binding.nextSeq(), 'TOOL_CALL', {
                        toolCalled: label,
                        status: 'FAILED',
                        label,
                        output: { refused: refusal.code },
                        ...subagentOf(binding),
                    });
                    throw new Error(refusal.message);
                }), context?.toolUse.id),
        } as unknown as BetaRunnableTool;
    });
}

// The per-run queue lives in `engine-tools/serial-queue.ts`, shared with Flue.
export { SerialQueue, type CallCheckpointHooks };

/**
 * The run's tools: the read surface and, unless the definition is read-only,
 * the propose surface, narrowed to the profile's tools when the run is a
 * profile's. The engine's own `activate_skill` is NOT among them: it is offered
 * beside this set (`skills.ts`), so an empty set still means a run that can
 * reach nothing.
 */
export function toolRunnerToolsFor(
    inv: McpInvocation,
    binding: ToolRunBinding,
    opts: {
        readonly readOnly: boolean;
        readonly profileTools?: readonly string[];
        readonly observe: (o: StepGuardObservation) => void;
        /**
         * The run's one queue, when the caller offers tools of its own beside
         * these (`activate_skill`, Step 2d): every call of the run waits on the
         * same queue, so the ledger's order is the order the calls were made.
         */
        readonly queue?: SerialQueue;
        /**
         * The run's existing latch, for a sub-agent's set (Step 2e): ONE latch
         * per run, so a flag raised in a child refuses the parent too.
         */
        readonly review?: ReviewLatch;
        /** The guard source prefix: the engine's own, or a sub-agent's (`subagentGuardSource`). */
        readonly sourcePrefix?: string;
    },
): OfferedToolSet<BetaRunnableTool<Record<string, unknown>>> {
    const queue = opts.queue ?? new SerialQueue();
    return offerToolSet(inv, (offered) => runnableToolFor(offered, binding, queue, inv.codeExecution, inv.memoryRecall), {
        sourcePrefix: opts.sourcePrefix ?? TOOL_RUNNER_GUARD_SOURCE,
        ...(opts.review ? { review: opts.review } : {}),
        observe: opts.observe,
        originFor: (toolCallId) => {
            const stepSeq = binding.originOf(toolCallId);
            return stepSeq === undefined ? undefined : { runId: binding.runId, stepSeq };
        },
        readOnly: opts.readOnly,
        ...(opts.profileTools ? { profileTools: opts.profileTools } : {}),
    });
}
