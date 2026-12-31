/**
 * THE `checkpoint` TOOL (canvas Phase 5.1 of `docs/ai-architecture/langflow.md`,
 * owner decisions 2026-12-10).
 *
 * A drawn flow's checkpoint is enforced by what the run is OFFERED: the tools
 * of the steps after it are held back (`CompiledFlow.segmentTools`), so the run
 * cannot reach them by reading the order wrongly. This tool is how the run
 * stops there. Calling it records the call and LATCHES a deferral whose target
 * is the checkpoint, so the run parks at AWAITING_APPROVAL on its conversation
 * exactly as a deferred tool call does (Step 2f). A person's Resume on the run
 * page approves it, and the resumed segment continues the same conversation
 * with the next segment's tools offered; Abort rejects it and ends the run.
 *
 * Inflect's own tool, offered to the PARENT beside the resolved set and only
 * for a run whose flow draws a checkpoint. It reads nothing and writes only its
 * step: it can stop a run, never widen one. A call past the last checkpoint is
 * refused by name, recorded as a FAILED step the model reads.
 */
import type { BetaRunnableTool, BetaToolRunContext } from '@anthropic-ai/sdk/lib/tools/BetaRunnableTool';

import { recordStep } from '@/lib/agentic/drivers/step-recorder';
import { asToolArgs } from '@/lib/agentic/engine-tools';
import { FLOW_CHECKPOINT_TOOL_NAME } from '@/lib/agentic/agent-flow';
import { inSpan, startToolCallSpan } from '@/lib/agentic/gen-ai-spans';

import { refuseOverTurnCap, stoppedMessage, subagentOf, type SerialQueue, type ToolRunBinding } from './tools';

/** A call to `checkpoint` after the flow's last checkpoint was approved. */
export const NO_CHECKPOINT_REMAINS = 'NO_CHECKPOINT_REMAINS';

/** What the model reads when it calls `checkpoint` with none left. */
export const NO_CHECKPOINT_REMAINS_MESSAGE =
    'Every checkpoint of this flow has already been approved. Continue with the remaining steps.';

/** The run's checkpoints, and how many a person has approved: which one the next call stops at. */
export interface RunCheckpoints {
    /** The flow's checkpoint keys, in their one order. */
    readonly keys: readonly string[];
    /** How many are approved: the run's segment. */
    readonly approved: number;
}

/**
 * The text a resumed segment answers the `checkpoint` call with: the approval,
 * and the tools it opened. Inflect's own words, so nothing tenant- or
 * model-authored reaches the result.
 */
export function checkpointApprovedResult(opened: readonly string[]): { content: string; isError: boolean } {
    const tools = opened.length > 0 ? ` The tools of the steps after it are now offered: ${opened.join(', ')}.` : '';
    return { content: `A person approved this checkpoint. Continue with the steps after it.${tools}`, isError: false };
}

/**
 * The `checkpoint` tool for a run whose flow draws one, or null for a run whose
 * flow draws none. It shares the run's serial queue, so a stop keeps its place
 * in the ledger's order.
 */
export function checkpointTool(
    binding: ToolRunBinding,
    checkpoints: RunCheckpoints | null,
    queue: SerialQueue,
): BetaRunnableTool<Record<string, unknown>> | null {
    if (checkpoints === null || checkpoints.keys.length === 0) return null;
    return {
        type: 'custom',
        name: FLOW_CHECKPOINT_TOOL_NAME,
        description:
            'Stop at the next checkpoint of the steps in your instructions and wait for a person to approve. Call it '
            + 'when you have finished every step before the checkpoint. The tools of the steps after it are offered '
            + 'only once a person approves.',
        input_schema: { type: 'object', properties: {}, additionalProperties: false },
        parse: (content: unknown) => asToolArgs(content),
        run: (_args: Record<string, unknown>, context?: BetaToolRunContext) =>
            queue.run(
                () =>
                    inSpan(startToolCallSpan({ runId: binding.runId, tool: FLOW_CHECKPOINT_TOOL_NAME }), () =>
                        reach(binding, checkpoints, context?.toolUse.id ?? ''),
                    ),
                context?.toolUse.id,
            ),
    };
}

/** One call: charged, recorded, and the run's stop latched. */
async function reach(binding: ToolRunBinding, checkpoints: RunCheckpoints, toolUseId: string): Promise<string> {
    const before = binding.stopped();
    if (before) throw new Error(stoppedMessage(before));

    const halt = binding.budget.charge('STEPS', 1);
    if (halt) {
        binding.stopAtCap(halt);
        throw new Error(halt.message);
    }
    const turn = binding.admitToolCall();
    if (!turn.allowed) return refuseOverTurnCap(binding, FLOW_CHECKPOINT_TOOL_NAME, turn);

    const seq = binding.nextSeq();
    const key = checkpoints.keys[checkpoints.approved];
    if (key === undefined) {
        binding.onFailure();
        await recordStep(binding.ctx, binding.runId, seq, 'TOOL_CALL', {
            toolCalled: FLOW_CHECKPOINT_TOOL_NAME,
            status: 'FAILED',
            label: FLOW_CHECKPOINT_TOOL_NAME,
            output: { refused: NO_CHECKPOINT_REMAINS },
            ...subagentOf(binding),
        });
        throw new Error(NO_CHECKPOINT_REMAINS_MESSAGE);
    }
    await recordStep(binding.ctx, binding.runId, seq, 'TOOL_CALL', {
        toolCalled: FLOW_CHECKPOINT_TOOL_NAME,
        status: 'DONE',
        label: FLOW_CHECKPOINT_TOOL_NAME,
        input: { checkpoint: key, position: checkpoints.approved + 1, of: checkpoints.keys.length },
        output: { deferred: true },
        ...subagentOf(binding),
    });
    // Latched after the step is in the ledger, as a deferred call's is: no
    // request leaves after it, and a later call of this turn is held.
    binding.latchDeferral({
        target: { kind: 'CHECKPOINT', checkpointKey: key },
        toolUseId,
        stepSeq: seq,
        toolCalled: FLOW_CHECKPOINT_TOOL_NAME,
    });
    // Never sent: the run parks on this turn with this call's slot left open,
    // and the resume fills it with the approval.
    return 'Stopped at the checkpoint; waiting for a person.';
}
