/**
 * How a replayed run marks one node (Phase 5.4 of
 * `docs/ai-architecture/langflow.md`): the shape's `replay` value and the
 * order the run reached it in. Pure, so both canvases and the list beside them
 * say the same thing about the same node.
 */
import type { ReplayNodeState, RunReplay } from '@/lib/processes/agent-view/agent-run-replay';

export type ReplayMark = '' | 'reached' | 'deviation' | 'failed' | 'unreached';

/**
 * `eligible` is whether a call could light the node at all (a tool, a skill,
 * a flow step that records a call). The rest of the drawing carries no mark.
 */
export function replayMarkOf(state: ReplayNodeState | undefined, eligible: boolean): ReplayMark {
    if (!eligible) return '';
    if (!state) return 'unreached';
    if (state.deviation) return 'deviation';
    if (state.failed > 0 && state.failed === state.calls) return 'failed';
    return 'reached';
}

/** 1-based order in which the run first reached each node it reached. */
export function reachOrder(replay: RunReplay): Record<string, number> {
    const out: Record<string, number> = {};
    Object.entries(replay.nodes)
        .sort(([, a], [, b]) => a.firstSeq - b.firstSeq)
        .forEach(([id], i) => {
            out[id] = i + 1;
        });
    return out;
}
