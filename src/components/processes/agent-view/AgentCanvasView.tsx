'use client';

/**
 * ONE AGENT ON THE CANVAS, read-only (Phase 2.2 of
 * `docs/ai-architecture/langflow.md`).
 *
 * tldraw, never xyflow (D-L2-3), and inside the process-canvas module, so the
 * licensed editor ships only in the `/processes` segment's chunk and the guard
 * `canvas-editor-stays-inside-its-module` needs no exception.
 *
 * ═══ NOTHING HERE CAN WRITE ═══
 *
 * The editor is put in read-only mode before anything is shown, the toolbar is
 * removed, and nothing listens for a change: there is no save path to reach,
 * and no layout is kept — positions are recomputed from the projection by the
 * process canvas's own layout engine on every open.
 *
 * Edges are tldraw's own arrows, unbound and placed from the layout. A spoke is
 * solid: it is a relation (this agent holds this tool), not an order. A
 * workflow's step order is solid where the engine walks it and DASHED where it
 * is advisory, which is the canvas's one visual statement about order.
 *
 * ═══ THE APPROVER'S DIFF (Phase 2.4) ═══
 *
 * Given a `diff`, the canvas draws the diff's graph instead: the version under
 * review plus what it removed, each changed node bordered and its change named
 * as its first badge. Same editor, same read-only mount, same layout engine;
 * the comparison itself is the pure `buildAgentViewDiff`.
 *
 * The tldraw watermark is left exactly where tldraw puts it (licence, 3.x).
 */
import 'tldraw/tldraw.css';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { createShapeId, type Editor, type TLComponents, Tldraw } from 'tldraw';

import type { AgentCanvasProjection } from '@/lib/agentic/agent-canvas-projection';
import {
    AGENT_VIEW_NODE_H,
    AGENT_VIEW_NODE_W,
    buildAgentViewGraph,
    layoutAgentViewGraph,
} from '@/lib/processes/agent-view/agent-canvas-graph';
import type { AgentViewDiff } from '@/lib/processes/agent-view/agent-canvas-diff';
import type { RunReplay } from '@/lib/processes/agent-view/agent-run-replay';

import { AGENT_VIEW_NODE_SHAPE_TYPE, AgentViewNodeShapeUtil, type AgentViewNodeShape } from './AgentViewNodeShapeUtil';
import { useAgentViewNodeText } from './agent-view-text';
import { reachOrder, replayMarkOf } from './replay-marks';
import { TLDRAW_ASSET_URLS } from '../tldraw/asset-urls';
import { frameVisibleContent } from '../tldraw/frame-content';
import { TldrawReaderLanguage, TLDRAW_READER_OVERRIDES } from '../tldraw/reader-language';

/** Module scope: a new array each render would remount the editor. */
const SHAPE_UTILS = [AgentViewNodeShapeUtil];
const OPTIONS = { maxPages: 1 } as const;
/** No toolbar, no style panel: there is nothing to draw with on a view. */
const COMPONENTS: TLComponents = { Toolbar: null, StylePanel: null, PageMenu: null, ActionsMenu: null };

export interface AgentCanvasViewProps {
    projection: AgentCanvasProjection;
    /**
     * The approver's diff of this projection's version against another
     * (`buildAgentViewDiff`). When given, its graph is drawn, marked.
     */
    diff?: AgentViewDiff | null;
    /**
     * A run replayed on the view (Phase 5.4): each tool and skill node it
     * reached is marked with the order it reached it in. Updated in place
     * while the run is live, never by remounting the editor.
     */
    replay?: RunReplay | null;
    /** Test seam: the mounted editor. */
    onEditorReady?: (editor: Editor) => void;
}

export function AgentCanvasView({ projection, diff = null, replay = null, onEditorReady }: AgentCanvasViewProps) {
    const textFor = useAgentViewNodeText();
    const t = useTranslations('agentCanvas');
    const graph = useMemo(() => diff?.graph ?? buildAgentViewGraph(projection), [diff, projection]);
    const positions = useMemo(() => layoutAgentViewGraph(graph), [graph]);
    const [editor, setEditor] = useState<Editor | null>(null);

    // Each node's replay mark and the badges it is drawn with. A tool or a
    // skill can be reached by a call; the rest of the drawing is not marked.
    const marked = useMemo(() => {
        const order = replay ? reachOrder(replay) : {};
        return graph.nodes.map((n) => {
            const text = textFor(n);
            const change = diff?.changeOf[n.id] ?? '';
            const state = replay?.nodes[n.id];
            const mark = replay ? replayMarkOf(state, n.kind === 'tool' || n.kind === 'skill') : '';
            const replayBadge =
                mark === '' || mark === 'unreached'
                    ? []
                    : [t('replay.note', { order: order[n.id] ?? 0, calls: state?.calls ?? 0 })];
            const changeBadge = change === '' ? [] : [t(`diff.mark.${change}`)];
            return { node: n, text, change, mark, badges: [...replayBadge, ...changeBadge, ...text.badges] };
        });
    }, [graph, textFor, diff, replay, t]);

    const handleMount = useCallback(
        (editor: Editor) => {
            const at = (id: string) => positions[id] ?? { x: 0, y: 0 };
            editor.createShapes(
                marked.map(({ node: n, text, change, mark, badges }) => ({
                    id: createShapeId(n.id),
                    type: AGENT_VIEW_NODE_SHAPE_TYPE,
                    x: at(n.id).x,
                    y: at(n.id).y,
                    props: {
                        w: AGENT_VIEW_NODE_W,
                        h: AGENT_VIEW_NODE_H,
                        kind: n.kind,
                        label: n.label,
                        ...text,
                        badges,
                        change,
                        replay: mark,
                    },
                })),
            );
            editor.createShapes(
                graph.edges.map((e) => {
                    const from = at(e.source);
                    const to = at(e.target);
                    const sx = from.x + AGENT_VIEW_NODE_W;
                    const sy = from.y + AGENT_VIEW_NODE_H / 2;
                    return {
                        id: createShapeId(`edge:${e.id}`),
                        type: 'arrow' as const,
                        x: sx,
                        y: sy,
                        props: {
                            start: { x: 0, y: 0 },
                            end: { x: to.x - sx, y: to.y + AGENT_VIEW_NODE_H / 2 - sy },
                            dash: e.advisory ? ('dashed' as const) : ('solid' as const),
                            color: 'grey' as const,
                            size: 's' as const,
                        },
                    };
                }),
            );
            editor.updateInstanceState({ isReadonly: true });
            frameVisibleContent(editor);
            setEditor(editor);
            onEditorReady?.(editor);
        },
        // tldraw calls `onMount` once, so a new `marked` does not remount the
        // editor: later marks reach the shapes through the effect below.
        [graph, positions, marked, onEditorReady],
    );

    // A live replay's new marks, written onto the shapes already drawn. The
    // instance is read-only, and tldraw drops every update while it is, so
    // the write is bracketed exactly as the flow canvas brackets its sync.
    useEffect(() => {
        if (!editor) return;
        editor.updateInstanceState({ isReadonly: false });
        try {
            editor.run(() => {
                for (const { node: n, mark, badges } of marked) {
                    const shape = editor.getShape<AgentViewNodeShape>(createShapeId(n.id));
                    if (!shape) continue;
                    if (shape.props.replay === mark && JSON.stringify(shape.props.badges) === JSON.stringify(badges)) continue;
                    editor.updateShape<AgentViewNodeShape>({
                        id: shape.id,
                        type: AGENT_VIEW_NODE_SHAPE_TYPE,
                        props: { replay: mark, badges },
                    });
                }
            });
        } finally {
            editor.updateInstanceState({ isReadonly: true });
        }
    }, [editor, marked]);

    return (
        <div className="h-full w-full" data-tldraw-agent-view="true" data-process-canvas="true">
            <Tldraw
                shapeUtils={SHAPE_UTILS}
                onMount={handleMount}
                options={OPTIONS}
                components={COMPONENTS}
                assetUrls={TLDRAW_ASSET_URLS}
                overrides={TLDRAW_READER_OVERRIDES}
            >
                <TldrawReaderLanguage />
            </Tldraw>
        </div>
    );
}
