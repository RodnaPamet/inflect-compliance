/**
 * What an invocation carries when its run may use `run_code` (agent code
 * execution, Step 3). Types only, so `lib/mcp/authorize.ts` can name the
 * field without loading the code-execution graph.
 *
 * The binding is the ONLY way the tool exists: `allReadTools` appends
 * `binding.tool` to an invocation that carries one, and every call still goes
 * through the funnel (`resolveOfferedTool`, `authorizeToolCall`) like any read
 * tool. An invocation the direct MCP route builds carries none, and so does
 * every invocation in production until Step 4 decides who is offered it.
 *
 * @module lib/agentic/code-execution/binding-types
 */
import type { McpReadTool } from '@/lib/mcp/tools/types';
import type { CodeStepOutput } from './code-step-view';

/** One guarded tool call the offer is about to run, as the engine named it. */
export interface CodeExecutionCallScope {
    /** The engine's own call id: the id the model holds for the call. */
    readonly toolCallId: string;
    /** The ledger step the engine will record the call at, when it said. */
    readonly stepSeq: number | undefined;
    readonly toolName: string;
}

export interface CodeExecutionBinding {
    /** The `run_code` tool, bound to this run. */
    readonly tool: McpReadTool<unknown>;
    /**
     * Run one guarded call of THIS run inside its scope (so `run_code` knows
     * which step it is) and, when it returns, keep the text the guard let
     * through, so a later `run_code` call may name it as an input (D-CX-6).
     * A call that throws keeps nothing.
     */
    aroundCall(scope: CodeExecutionCallScope, call: () => Promise<string>): Promise<string>;
    /**
     * The result of a `run_code` call the guard let through, ONCE (Step 5): the
     * engine records it as the step's output, so the run page shows what the
     * program printed. Undefined for any other call, for a call that threw
     * (refused or flagged), and on a second read.
     */
    takeReleasedResult(toolCallId: string): CodeStepOutput | undefined;
    /**
     * Why the engine did not put the tool in this run's manifest although the
     * run's profile names it (agent code execution, Step 4):
     * `CODE_EXECUTION_OFF` while the deployment or the workspace switch is off.
     * The offer records it as the omission's reason, never as an ungranted
     * tool. Absent when the tool is offered or the profile does not name it.
     */
    readonly withheld?: 'CODE_EXECUTION_OFF';
}
