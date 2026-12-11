/**
 * A RUN, REPLAYED ON THE AGENT'S DRAWING (Phase 5.4 of
 * `docs/ai-architecture/langflow.md`; owner decisions 2026-12-11).
 *
 * Pure and renderer-free: it names no tldraw type, reads no table and takes
 * the run's steps as the step feed projects them (`RunStepFeedRow`). It says,
 * for each tool call the run recorded, which node of the drawing it belongs
 * to, and which of those calls went BACK in the drawn order.
 *
 * ═══ TWO DRAWINGS ═══
 *
 * - A version with a DRAWN FLOW is replayed on its flow. A read or propose
 *   call lights the step that names its tool; a call of the engine's
 *   `checkpoint` tool lights the checkpoint it stopped at (the key the engine
 *   recorded); a delegation, and every step the sub-agent took inside it,
 *   lights the `subagent` step naming that sub-agent. A synthesis step is
 *   model work and records no call, so it is never lit, and the page says so.
 * - Anything else (a form-built version, a registry workflow, or a reader the
 *   profile layer is not shown to) is replayed on the hub-and-spoke view: a
 *   call lights the tool node it called, `activate_skill` the skill it
 *   activated. That drawing has no order, so nothing on it is a deviation.
 *
 * ═══ A DEVIATION IS GOING BACK (owner decision 2026-12-11) ═══
 *
 * A call is a deviation when the step it lights comes EARLIER in the drawn
 * order than a step the run had already reached: the step is an ancestor,
 * through the flow's edges, of a reached step. Two steps on parallel branches
 * are not ordered against each other, so taking one after the other is not a
 * deviation; repeating a step is not one either. A step never reached is
 * "not reached", never a deviation. The flow's order is advisory (the engine
 * may deviate), so a deviation is SHOWN, never hidden and never refused.
 *
 * Where two steps name the same tool, the call lights the first of them in
 * drawn order that would NOT be a deviation, and the first of them when every
 * one would. A call matching no step is counted as not drawn, and listed.
 */
import {
    FLOW_CHECKPOINT_TOOL_NAME,
    topologicalOrder,
    type AgentFlow,
    type AgentFlowNode,
} from '@/lib/agentic/agent-flow';

/** The engine's own tools, which the register never granted and no flow draws. */
const ACTIVATE_SKILL_TOOL = 'activate_skill';
const DELEGATE_TOOL = 'delegate';

/** The step columns the replay reads, as the step feed projects them. */
export interface ReplayableStep {
    seq: number;
    kind: string;
    status: string;
    tool: string | null;
    subagent: string | null;
    delegation: { agent: string } | null;
    inputJson: string | null;
}

/** Why a recorded call lights no node. */
export type ReplayUnplaced =
    /** The engine's own tool, which no drawing has a node for (`activate_skill` on a flow). */
    | 'ENGINE_TOOL'
    /** No node of the drawing names what the call did. */
    | 'NOT_DRAWN';

export interface ReplayCall {
    seq: number;
    status: string;
    tool: string | null;
    /** The node it lights, or null. */
    nodeId: string | null;
    unplaced: ReplayUnplaced | null;
    /** It went back in the drawn order. Always false on a drawing with no order. */
    deviation: boolean;
}

export interface ReplayNodeState {
    /** Calls that lit it. */
    calls: number;
    /** Of those, the ones that failed. */
    failed: number;
    /** At least one of its calls was a deviation. */
    deviation: boolean;
    /** The seq of its first call: the order the run reached it in. */
    firstSeq: number;
}

export interface RunReplay {
    /** `FLOW` when replayed on a drawn flow; `TOOLS` on the hub-and-spoke view. */
    drawing: 'FLOW' | 'TOOLS';
    /** Every tool call, in ledger order. Model calls and syntheses are not calls. */
    calls: ReplayCall[];
    /** Keyed by node id: a flow step's key, or a view node's id. */
    nodes: Record<string, ReplayNodeState>;
    deviations: number;
    /** Calls the drawing has no node for (`NOT_DRAWN`). */
    notDrawn: number;
}

/** The only input members the replay reads: a checkpoint's key, a skill's name, a delegate's agent. */
const REPLAY_INPUT_KEYS = ['checkpoint', 'name', 'agent'] as const;

/**
 * A step as the replay keeps it: the feed's row with its input cut to the
 * members the replay reads, so a page holding a long run's ledger does not
 * also hold every tool call's arguments.
 */
export function replayableStepOf(row: ReplayableStep): ReplayableStep {
    let inputJson: string | null = null;
    if (row.kind === 'TOOL_CALL' && row.inputJson) {
        const input = inputOf(row);
        if (input) {
            const kept: Record<string, string> = {};
            for (const k of REPLAY_INPUT_KEYS) {
                const v = stringField(input, k);
                if (v !== null) kept[k] = v;
            }
            if (Object.keys(kept).length > 0) inputJson = JSON.stringify(kept);
        }
    }
    return {
        seq: row.seq,
        kind: row.kind,
        status: row.status,
        tool: row.tool,
        subagent: row.subagent,
        delegation: row.delegation ? { agent: row.delegation.agent } : null,
        inputJson,
    };
}

function inputOf(step: ReplayableStep): Record<string, unknown> | null {
    if (!step.inputJson) return null;
    try {
        const parsed: unknown = JSON.parse(step.inputJson);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
    } catch {
        return null;
    }
}

function stringField(input: Record<string, unknown> | null, key: string): string | null {
    const v = input?.[key];
    return typeof v === 'string' && v.length > 0 ? v : null;
}

/** The tool calls of a ledger, in order. */
function toolCalls(steps: readonly ReplayableStep[]): ReplayableStep[] {
    return [...steps].filter((s) => s.kind === 'TOOL_CALL').sort((a, b) => a.seq - b.seq);
}

function record(nodes: Record<string, ReplayNodeState>, id: string, step: ReplayableStep, deviation: boolean): void {
    const state = nodes[id] ?? { calls: 0, failed: 0, deviation: false, firstSeq: step.seq };
    state.calls += 1;
    if (step.status === 'FAILED') state.failed += 1;
    if (deviation) state.deviation = true;
    nodes[id] = state;
}

function finish(drawing: RunReplay['drawing'], calls: ReplayCall[], nodes: Record<string, ReplayNodeState>): RunReplay {
    return {
        drawing,
        calls,
        nodes,
        deviations: calls.filter((c) => c.deviation).length,
        notDrawn: calls.filter((c) => c.unplaced === 'NOT_DRAWN').length,
    };
}

/** Every node's ancestors through the flow's edges (the steps drawn before it). */
function ancestorsOf(flow: Pick<AgentFlow, 'nodes' | 'edges'>): Map<string, Set<string>> {
    const parents = new Map<string, string[]>(flow.nodes.map((n) => [n.key, []]));
    for (const e of flow.edges) parents.get(e.to)?.push(e.from);
    const memo = new Map<string, Set<string>>();
    const visit = (key: string, path: Set<string>): Set<string> => {
        const known = memo.get(key);
        if (known) return known;
        const out = new Set<string>();
        // A cycle never saves, but a stored row is read defensively: a key
        // already on the path contributes nothing more.
        path.add(key);
        for (const p of parents.get(key) ?? []) {
            if (path.has(p)) continue;
            out.add(p);
            for (const a of visit(p, path)) out.add(a);
        }
        path.delete(key);
        memo.set(key, out);
        return out;
    };
    for (const n of flow.nodes) visit(n.key, new Set());
    return memo;
}

/**
 * Replay a run on its version's drawn flow.
 */
export function replayOnFlow(flow: Pick<AgentFlow, 'nodes' | 'edges'>, steps: readonly ReplayableStep[]): RunReplay {
    const order = topologicalOrder(flow) ?? flow.nodes;
    const ancestors = ancestorsOf(flow);
    const reached = new Set<string>();
    const nodes: Record<string, ReplayNodeState> = {};
    const calls: ReplayCall[] = [];

    // A step deviates when it is drawn before a step already reached.
    const deviates = (key: string) => [...reached].some((r) => r !== key && ancestors.get(r)?.has(key) === true);
    const pick = (candidates: AgentFlowNode[]): AgentFlowNode | null =>
        candidates.find((n) => !deviates(n.key)) ?? candidates[0] ?? null;

    for (const step of toolCalls(steps)) {
        const input = inputOf(step);
        let candidates: AgentFlowNode[];
        let engineTool = false;
        if (step.subagent !== null) {
            // A step the sub-agent took inside a delegation belongs to the
            // flow step that delegated to it.
            candidates = order.filter((n) => n.kind === 'subagent' && n.subagent === step.subagent);
        } else if (step.tool === DELEGATE_TOOL) {
            const agent = step.delegation?.agent ?? stringField(input, 'agent');
            candidates = order.filter((n) => n.kind === 'subagent' && agent !== null && n.subagent === agent);
        } else if (step.tool === FLOW_CHECKPOINT_TOOL_NAME) {
            const key = stringField(input, 'checkpoint');
            candidates = order.filter((n) => n.kind === 'checkpoint' && n.key === key);
        } else if (step.tool === ACTIVATE_SKILL_TOOL) {
            candidates = [];
            engineTool = true;
        } else {
            candidates = order.filter((n) => (n.kind === 'read' || n.kind === 'propose') && n.tool === step.tool);
        }

        const node = pick(candidates);
        if (node === null) {
            calls.push({
                seq: step.seq,
                status: step.status,
                tool: step.tool,
                nodeId: null,
                unplaced: engineTool ? 'ENGINE_TOOL' : 'NOT_DRAWN',
                deviation: false,
            });
            continue;
        }
        const deviation = deviates(node.key);
        reached.add(node.key);
        record(nodes, node.key, step, deviation);
        calls.push({ seq: step.seq, status: step.status, tool: step.tool, nodeId: node.key, unplaced: null, deviation });
    }
    return finish('FLOW', calls, nodes);
}

/**
 * Replay a run on the hub-and-spoke view: each call lights the tool node it
 * called, or the skill it activated. `nodeIds` are the view's node ids
 * (`tool:<name>`, `skill:<origin>:<name>`, …).
 */
export function replayOnTools(nodeIds: readonly string[], steps: readonly ReplayableStep[]): RunReplay {
    const ids = new Set(nodeIds);
    const skills = nodeIds.filter((id) => id.startsWith('skill:'));
    const nodes: Record<string, ReplayNodeState> = {};
    const calls: ReplayCall[] = [];
    for (const step of toolCalls(steps)) {
        let nodeId: string | null = null;
        if (step.tool === ACTIVATE_SKILL_TOOL) {
            const name = stringField(inputOf(step), 'name');
            nodeId = name === null ? null : skills.find((id) => id.endsWith(`:${name}`)) ?? null;
        } else if (step.tool !== null && ids.has(`tool:${step.tool}`)) {
            nodeId = `tool:${step.tool}`;
        }
        if (nodeId === null) {
            // The view draws no node for the engine's own delegation and
            // checkpoint tools; any other unmatched call is a fact to list.
            const engineTool = step.tool === DELEGATE_TOOL || step.tool === FLOW_CHECKPOINT_TOOL_NAME;
            calls.push({
                seq: step.seq,
                status: step.status,
                tool: step.tool,
                nodeId: null,
                unplaced: engineTool ? 'ENGINE_TOOL' : 'NOT_DRAWN',
                deviation: false,
            });
            continue;
        }
        record(nodes, nodeId, step, false);
        calls.push({ seq: step.seq, status: step.status, tool: step.tool, nodeId, unplaced: null, deviation: false });
    }
    return finish('TOOLS', calls, nodes);
}
