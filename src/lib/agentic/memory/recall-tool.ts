/**
 * THE `recall_memory` ARM (agent memory, Step 5; `docs/agent-memory-design.md`).
 *
 * One binding per run segment, built by an engine that runs profiles (the Tool
 * Runner and Managed Agents) for a version whose memory mode recalls and which
 * names the tool. The engine puts the tool in the run's manifest only while the
 * workspace's memory switch is on; otherwise the binding carries `withheld`.
 * Every call then goes through the funnel like any read tool: the manifest,
 * the grant, the policy card, the autonomy rung, `agent_memory.recall`, the
 * guard and the provenance block that marks the answer as data.
 *
 * What the arm adds, per call:
 *   - the workspace's switch, asked AGAIN (an owner turning memory off takes
 *     effect at the next call, not the next run);
 *   - the version's kinds: only those are recalled;
 *   - the run's limit: at most `RECALL_PER_RUN_MAX` DISTINCT memories across the
 *     run, counted from what the guard let through, and seeded from the run's
 *     ledger so a retried or resumed segment does not start the count again. A
 *     memory returned again counts once; a call that would pass the limit
 *     returns what fits and says so, and a call after it is refused.
 *
 * The ids a call gave the model go on its ledger step (`takeRecalled`), never
 * the text: the text is the agent's memory, read again from the store. The
 * texts the guard let through are held in memory for remember
 * (`recalledTexts`), which does not write a fact the run only read back.
 *
 * @module lib/agentic/memory/recall-tool
 */
import { AsyncLocalStorage } from 'node:async_hooks';

import type { RequestContext } from '@/app-layer/types';
import { recallAgentMemories } from '@/app-layer/usecases/agent-memory';
import { readAgentOversightSettings } from '@/app-layer/usecases/agent-oversight-settings';
import type { MemoryEmbedder } from '@/app-layer/services/agent-memory-embedding';
import type { CodeExecutionCallScope } from '@/lib/agentic/code-execution/binding-types';
import { runInTenantContext } from '@/lib/db-context';
import { AppError, ConflictError, ForbiddenError } from '@/lib/errors/types';
import type { McpReadTool } from '@/lib/mcp/tools/types';
import { recordAgentMemoryRecall } from '@/lib/observability/integration-metrics';

import { namesRecallMemory, runsMemoryRecall } from '@/lib/agentic/agent-profile';
import type { AgentDriver } from '@/lib/agentic/agent-driver';
import type { ProfileRunSpec } from '@/lib/agentic/workflow-types';

import { effectiveProfileMemory, type ProfileMemory } from './profile-memory';
import { RECALL_STEP_OUTPUT_KEY, type MemoryRecallBinding, type MemoryRecallStepOutput } from './recall-binding-types';
import {
    RECALL_MEMORY_DESCRIPTION,
    RECALL_MEMORY_INPUT_SCHEMA,
    RECALL_MEMORY_TOOL_NAME,
    RECALL_PER_RUN_MAX,
    recallMemoryArgsSchema,
    type RecallMemoryArgs,
} from './recall-tool-shape';

/**
 * How many of the run's earlier `recall_memory` steps the seed reads. Each
 * returns at most ten ids, so this is far past any run under the limit; a run
 * with more is treated as at its limit rather than counted in part.
 */
const SEED_STEPS_MAX = 200;

export interface MemoryRecallDeps {
    readonly ctx: RequestContext;
    readonly runId: string;
    /** The run's version's memory settings, as admission compiled them. */
    readonly memory: ProfileMemory;
    /** The workspace's switch as read when the segment opened: off, the tool is withheld. */
    readonly workspaceEnabled: boolean;
    /** Test seam: the embedder `recallAgentMemories` uses. */
    readonly embedder?: MemoryEmbedder;
    readonly now?: () => Date;
}

/** The binding, with the texts this segment was given: held in memory for remember, never stored. */
export interface RunMemoryRecall extends MemoryRecallBinding {
    recalledTexts(): readonly string[];
}

function refused(reason: string, message: string): AppError {
    recordAgentMemoryRecall({ outcome: 'refused', reason });
    return reason === 'MEMORY_OFF' ? new ForbiddenError(message, { reason }) : new ConflictError(message, { reason });
}

/** The ids an earlier step of this run recorded, or `null` when the run holds more steps than are read. */
async function readRecalledSoFar(ctx: RequestContext, runId: string): Promise<Set<string> | null> {
    const steps = await runInTenantContext(ctx, (db) =>
        db.workflowStep.findMany({
            where: { tenantId: ctx.tenantId, runId, kind: 'TOOL_CALL', toolCalled: RECALL_MEMORY_TOOL_NAME, status: 'DONE' },
            select: { outputJson: true },
            orderBy: { seq: 'asc' },
            take: SEED_STEPS_MAX + 1,
        }),
    );
    if (steps.length > SEED_STEPS_MAX) return null;
    const seen = new Set<string>();
    for (const step of steps) {
        if (!step.outputJson) continue;
        let parsed: unknown;
        try {
            parsed = JSON.parse(step.outputJson);
        } catch {
            continue;
        }
        const ids = (parsed as Record<string, unknown> | null)?.[RECALL_STEP_OUTPUT_KEY];
        if (!Array.isArray(ids)) continue;
        for (const id of ids) if (typeof id === 'string') seen.add(id);
    }
    return seen;
}

export function openMemoryRecall(deps: MemoryRecallDeps): RunMemoryRecall {
    const { ctx, runId, memory } = deps;
    const scope = new AsyncLocalStorage<CodeExecutionCallScope>();
    /** The memories a call produced, until the guard lets its answer through. */
    const produced = new Map<string, { readonly id: string; readonly text: string }[]>();
    /** The text of every memory a released call gave the model. */
    const givenTexts = new Set<string>();
    /** Ids a released call gave the model, until its ledger step takes them. */
    const released = new Map<string, MemoryRecallStepOutput>();
    /** Every distinct memory this run has been given. Seeded from the ledger on first use. */
    let seen: Set<string> | null = null;
    let ledgerPastSeed = false;

    const recall = async (args: RecallMemoryArgs) => {
        const call = scope.getStore();
        // The veto, asked at every call: memory off takes effect now.
        if (!(await readAgentOversightSettings(ctx)).agentMemoryEnabled) {
            throw refused('MEMORY_OFF', 'Memory is off in this workspace, so this agent recalls nothing.');
        }
        if (seen === null) {
            const read = await readRecalledSoFar(ctx, runId);
            // More earlier steps than the seed reads: at the limit, never counted in part.
            ledgerPastSeed = read === null;
            seen = read ?? new Set();
        }
        const given = seen;
        if (ledgerPastSeed || given.size >= RECALL_PER_RUN_MAX) {
            throw refused(
                'RUN_CAP_REACHED',
                `This run has already been given ${RECALL_PER_RUN_MAX} memories, the most one run recalls.`,
            );
        }
        let result;
        try {
            result = await recallAgentMemories(
                ctx,
                { query: args.query, limit: args.limit, categories: memory.categories },
                { ...(deps.now ? { now: deps.now() } : {}), ...(deps.embedder ? { embedder: deps.embedder } : {}) },
            );
        } catch (e) {
            const reason = e instanceof AppError ? (e.details as { reason?: unknown } | undefined)?.reason : undefined;
            recordAgentMemoryRecall({ outcome: 'refused', reason: typeof reason === 'string' ? reason : 'error' });
            throw e;
        }
        // The run's limit: a memory it was already given counts nothing; a new
        // one only while the run is under the limit.
        let room = RECALL_PER_RUN_MAX - given.size;
        let cut = 0;
        const memories = result.memories.filter((m) => {
            if (given.has(m.id)) return true;
            if (room > 0) {
                room--;
                return true;
            }
            cut++;
            return false;
        });
        if (call) produced.set(call.toolCallId, memories.map((m) => ({ id: m.id, text: m.text })));
        recordAgentMemoryRecall({ outcome: 'recalled', reason: cut > 0 ? 'run_cap_reached' : 'none' });
        return {
            memories: memories.map((m) => ({
                memoryId: m.id,
                kind: m.category,
                rememberedOn: m.rememberedAt.toISOString().slice(0, 10),
                relevance: m.score,
                text: m.text,
            })),
            ...(memories.length === 0 ? { note: 'This agent remembers nothing that matches.' } : {}),
            ...(cut > 0
                ? { runLimitReached: `This run has now been given ${RECALL_PER_RUN_MAX} memories; ${cut} more were left out.` }
                : {}),
            ...(result.otherRevision > 0 || result.unreadable > 0 || result.truncated
                ? {
                      notSearched: {
                          embeddedByAnotherModel: result.otherRevision,
                          unreadable: result.unreadable,
                          moreThanOneRecallReads: result.truncated,
                      },
                  }
                : {}),
        };
    };

    const tool: McpReadTool<RecallMemoryArgs> = {
        name: RECALL_MEMORY_TOOL_NAME,
        description: RECALL_MEMORY_DESCRIPTION,
        inputSchema: RECALL_MEMORY_INPUT_SCHEMA as unknown as Record<string, unknown>,
        argsSchema: recallMemoryArgsSchema,
        // `agent_memory:read` for an API key; every product role holds the key.
        resourceScope: { resource: 'agent_memory', action: 'read' },
        authorize: {
            keys: ['agent_memory.recall'],
            basis: 'effective',
            mirrors:
                'none: no human route recalls an agent’s memories inside a run; a person reads them under ' +
                '`agent_memory.view` (listAgentMemories)',
        },
        run: (_ctx, args) => recall(args),
    };

    return {
        tool: tool as McpReadTool<unknown>,
        aroundCall: async (callScope, call) => {
            let text: string;
            try {
                text = await scope.run(callScope, call);
            } catch (e) {
                // Refused, or flagged by the guard: the model was given nothing.
                produced.delete(callScope.toolCallId);
                throw e;
            }
            const memories = produced.get(callScope.toolCallId);
            produced.delete(callScope.toolCallId);
            if (memories) {
                for (const m of memories) {
                    seen?.add(m.id);
                    givenTexts.add(m.text);
                }
                released.set(callScope.toolCallId, { recalledMemoryIds: memories.map((m) => m.id) });
            }
            return text;
        },
        takeRecalled: (toolCallId) => {
            const out = released.get(toolCallId);
            released.delete(toolCallId);
            return out;
        },
        recalledTexts: () => [...givenTexts],
        ...(deps.workspaceEnabled ? {} : { withheld: 'MEMORY_OFF' as const }),
    };
}

/**
 * The binding an engine gives a profile's run segment, or `null` when the run
 * does not recall: no profile, a version whose memory is off or which does
 * not name the tool, or an engine that does not bind it. `offered` says
 * whether the engine puts the tool in the manifest: the version recalls AND
 * the workspace's switch, read now, is on (`effectiveProfileMemory`, the one
 * place the two meet). Off, the binding carries `withheld: 'MEMORY_OFF'`.
 */
export async function memoryRecallForRun(
    ctx: RequestContext,
    runId: string,
    profile: ProfileRunSpec | undefined,
    driver: AgentDriver,
): Promise<{ readonly binding: RunMemoryRecall; readonly offered: boolean } | null> {
    if (!profile?.memory || !namesRecallMemory(profile.toolNames) || !runsMemoryRecall(driver)) return null;
    const workspaceEnabled = (await readAgentOversightSettings(ctx)).agentMemoryEnabled;
    const offered = effectiveProfileMemory(profile.memory, workspaceEnabled).mode !== 'OFF';
    return { binding: openMemoryRecall({ ctx, runId, memory: profile.memory, workspaceEnabled: offered }), offered };
}
