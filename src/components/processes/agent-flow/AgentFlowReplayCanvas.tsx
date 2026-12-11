'use client';

/**
 * A RUN REPLAYED ON ITS DRAWN FLOW (Phase 5.4 of
 * `docs/ai-architecture/langflow.md`).
 *
 * The flow canvas, read-only, with each step the run reached marked by the
 * order it reached it in, the number of calls it took, and whether it went
 * back in the drawn order (`replayOnFlow`). A step the run never reached
 * recedes. Nothing here can move a box or change the flow: the canvas is
 * mounted `readOnly` and given no handlers.
 */
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import type { Editor } from 'tldraw';

import type { AgentFlow } from '@/lib/agentic/agent-flow';
import { draftFromFlow, layoutForDraft, type FlowLayout } from '@/lib/processes/agent-flow/agent-flow-document';
import type { RunReplay } from '@/lib/processes/agent-view/agent-run-replay';

import { AgentFlowCanvas, type AgentFlowCanvasNode } from './AgentFlowCanvas';
import { reachOrder, replayMarkOf } from '../agent-view/replay-marks';

/** Module scope: a new object each render would re-lay the boxes out. */
const EMPTY_LAYOUT: FlowLayout = {};

export interface AgentFlowReplayCanvasProps {
    flow: AgentFlow;
    replay: RunReplay;
    /** Where the editor last left the boxes; missing boxes are laid out. */
    savedLayout?: FlowLayout;
    /** Test seam: the mounted editor. */
    onEditorReady?: (editor: Editor) => void;
}

export function AgentFlowReplayCanvas({ flow, replay, savedLayout = EMPTY_LAYOUT, onEditorReady }: AgentFlowReplayCanvasProps) {
    const t = useTranslations('agentFlow');
    const tCanvas = useTranslations('agentCanvas');
    const draft = useMemo(() => draftFromFlow(flow), [flow]);
    const layout = useMemo(() => layoutForDraft(draft, savedLayout), [draft, savedLayout]);

    const nodes = useMemo((): AgentFlowCanvasNode[] => {
        const order = reachOrder(replay);
        return flow.nodes.map((n) => {
            const state = replay.nodes[n.key];
            // A synthesis is model work and records no call: never marked.
            const mark = replayMarkOf(state, n.kind !== 'synthesis');
            const detail =
                n.kind === 'read' || n.kind === 'propose'
                    ? n.tool
                    : n.kind === 'subagent'
                      ? n.subagent ?? t('detail.retiredProfile')
                      : n.kind === 'checkpoint'
                        ? t('detail.checkpoint')
                        : t('detail.synthesis');
            return {
                key: n.key,
                kind: n.kind,
                label: n.label,
                detail,
                problems: [],
                change: '',
                replay: mark,
                replayNote:
                    state === undefined
                        ? ''
                        : mark === 'deviation'
                          ? tCanvas('replay.noteDeviation', { order: order[n.key] ?? 0, calls: state.calls })
                          : tCanvas('replay.note', { order: order[n.key] ?? 0, calls: state.calls }),
            };
        });
    }, [flow, replay, t, tCanvas]);

    const edges = useMemo(() => flow.edges.map((e) => ({ ...e, change: '' })), [flow]);

    return <AgentFlowCanvas nodes={nodes} edges={edges} layout={layout} readOnly onEditorReady={onEditorReady} />;
}
