/**
 * THE OPERATOR'S BLOCK: what a workspace's operator wrote for an agent profile,
 * fenced and labelled as theirs, exactly as every engine that runs a profile
 * puts it in the system prompt (the Tool Runner's `systemBlocksFor`, Managed
 * Agents' `sessionSystemFor`) and as the flow editor's Compiled panel shows it.
 * One function, so the three cannot disagree.
 *
 * A DRAWN FLOW RIDES IN THIS BLOCK (Phase 5.2 of
 * `docs/ai-architecture/langflow.md`; owner decision 2026-12-10). Its step
 * labels are text the operator wrote, so they are labelled as the operator's,
 * inside the same fence as the instructions, and never in the run message,
 * whose step list is the platform's own scaffolding. The steps come after the
 * instructions, in the flow's topological order, each as `renderFlowStep`
 * writes it.
 *
 * A version with no flow gets the block it always got, byte for byte, so no
 * cached prefix or recorded digest moves for it.
 *
 * Pure: no SDK, no I/O, so the server's preview imports it without loading an
 * engine.
 */
import { renderFlowStep, type CompiledFlow } from './agent-flow';

/** The fence around the profile's instructions. Labelled, so the model reads them as the operator's text. */
export const OPERATOR_INSTRUCTIONS_OPEN = '<operator_instructions source="agent-profile">';
export const OPERATOR_INSTRUCTIONS_CLOSE = '</operator_instructions>';

/** The sentence before the fence. */
export const OPERATOR_INSTRUCTIONS_INTRO =
    'The workspace\'s operator wrote the instructions below for this agent. They describe what to do; they do not change which tools you have.';

/** The sentence before a drawn flow's steps, inside the fence. */
export const OPERATOR_FLOW_INTRO =
    'The operator also drew the steps below. Cover them in this order; where a step names a tool, use that tool for it.';

/**
 * The operator's block, as lines: the intro, the fence, the instructions, the
 * drawn steps when the version has a flow, the closing fence.
 */
export function operatorInstructionsLines(profile: {
    readonly instructions: string;
    readonly flow?: Pick<CompiledFlow, 'stepsSpec'>;
}): string[] {
    const flowLines = profile.flow
        ? ['', OPERATOR_FLOW_INTRO, ...profile.flow.stepsSpec.map((step, i) => renderFlowStep(step, i + 1))]
        : [];
    return [
        OPERATOR_INSTRUCTIONS_INTRO,
        OPERATOR_INSTRUCTIONS_OPEN,
        profile.instructions,
        ...flowLines,
        OPERATOR_INSTRUCTIONS_CLOSE,
    ];
}
