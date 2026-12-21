/**
 * What an invocation carries when its run may use `recall_memory` (agent
 * memory, Step 5). Types only, so `lib/mcp/authorize.ts` can name the field
 * without loading the memory graph.
 *
 * The binding is the ONLY way the tool exists, as `run_code`'s is: `allReadTools`
 * appends `binding.tool` to an invocation that carries one, and every call
 * still goes through the funnel (`resolveOfferedTool`, `authorizeToolCall`)
 * like any read tool. An invocation the direct MCP route builds carries none.
 *
 * @module lib/agentic/memory/recall-binding-types
 */
import type { McpReadTool } from '@/lib/mcp/tools/types';
import type { CodeExecutionCallScope } from '@/lib/agentic/code-execution/binding-types';

/** What a `recall_memory` step records: the ids of the memories it gave the model, never their text. */
export interface MemoryRecallStepOutput {
    readonly recalledMemoryIds: readonly string[];
}

/** The key a `recall_memory` step's output carries its ids under. */
export const RECALL_STEP_OUTPUT_KEY = 'recalledMemoryIds';

export interface MemoryRecallBinding {
    /** The `recall_memory` tool, bound to this run's agent, version and limit. */
    readonly tool: McpReadTool<unknown>;
    /**
     * Run one guarded `recall_memory` call inside its scope, so the tool knows
     * which call it answers. When the guard lets the answer through, the
     * memories it carried count against the run's limit; a call that throws
     * (refused, or flagged by the guard) counts nothing.
     */
    aroundCall(scope: CodeExecutionCallScope, call: () => Promise<string>): Promise<string>;
    /** The ids a released `recall_memory` call gave the model, ONCE, for its ledger step. */
    takeRecalled(toolCallId: string): MemoryRecallStepOutput | undefined;
    /**
     * Why the engine did not put the tool in this run's manifest although the
     * run's version names it: `MEMORY_OFF` while the workspace's memory switch
     * is off. Recorded as the omission's reason, never as an ungranted tool.
     */
    readonly withheld?: 'MEMORY_OFF';
}
