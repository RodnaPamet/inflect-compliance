'use client';

/**
 * THE AGENT-FLOW CANVAS (Phases 3 and 4 of `docs/ai-architecture/langflow.md`).
 *
 * tldraw, never xyflow (D-L2-3), inside the process-canvas module, so the
 * licensed editor ships only in the `/processes` segment and the module guard
 * needs no exception. The watermark stays where tldraw puts it.
 *
 * ═══ THE CANVAS OWNS GEOMETRY; THE INSPECTOR OWNS LOGIC ═══
 *
 * The flow (steps, tools, profiles, connections) arrives as props and is drawn;
 * the canvas never changes it. What a person can do here is MOVE a box, which is
 * reported through `onMove` as a layout change, and SELECT one, reported through
 * `onSelect`. There is no toolbar to draw with, a shape cannot be deleted from
 * the canvas (a before-delete handler refuses every deletion the sync did not
 * make), and a shape that is not one of ours is removed at the next sync. So no
 * gesture here produces a change to the flow, and the only write the editor
 * makes — a new profile version — is the inspector's.
 *
 * ═══ ORDER IS ADVISORY, AND DRAWN SO ═══
 *
 * Every connection is a dashed arrow: a reasoning engine reads a flow's order as
 * a specification and may deviate (the table in § The decision). Steps are
 * solid, because what they name — a tool, a propose step, a subagent — is
 * enforced by the funnel. Each connection explains itself on its midpoint
 * (`AgentFlowConnections`).
 */
import 'tldraw/tldraw.css';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createShapeId, type Editor, type TLComponents, type TLShapeId, Tldraw } from 'tldraw';

import { AGENT_FLOW_NODE_H, AGENT_FLOW_NODE_W, type FlowLayout } from '@/lib/processes/agent-flow/agent-flow-document';

import { AgentFlowConnections, AgentFlowConnectionsContext, type AgentFlowConnection } from './AgentFlowConnections';
import { AGENT_FLOW_NODE_SHAPE_TYPE, AgentFlowNodeShapeUtil, type AgentFlowNodeShape } from './AgentFlowNodeShapeUtil';
import { TLDRAW_ASSET_URLS } from '../tldraw/asset-urls';
import { frameVisibleContent } from '../tldraw/frame-content';
import { TldrawReaderLanguage, TLDRAW_READER_OVERRIDES } from '../tldraw/reader-language';

/** Module scope: a new array each render would remount the editor. */
const SHAPE_UTILS = [AgentFlowNodeShapeUtil];
const OPTIONS = { maxPages: 1 } as const;
/** No toolbar, no style panel: the inspector is where a flow is changed. */
const COMPONENTS: TLComponents = {
    Toolbar: null,
    StylePanel: null,
    PageMenu: null,
    ActionsMenu: null,
    InFrontOfTheCanvas: AgentFlowConnections,
};

/** One step, its text already resolved. */
export interface AgentFlowCanvasNode {
    key: string;
    kind: string;
    label: string;
    detail: string;
    problems: string[];
    /** The approver's diff: 'added' | 'changed' | 'removed', or '' for none. */
    change: string;
    /** A replayed run's mark (Phase 5.4), or absent / '' when no run is replayed. */
    replay?: string;
    /** The replay's translated line for this step, or absent / ''. */
    replayNote?: string;
}

export interface AgentFlowCanvasEdge {
    from: string;
    to: string;
    /** The approver's diff: 'added' | 'removed', or '' for none. */
    change: string;
}

export interface AgentFlowCanvasProps {
    nodes: readonly AgentFlowCanvasNode[];
    edges: readonly AgentFlowCanvasEdge[];
    layout: FlowLayout;
    /** The boxes the person moved, and where to: a LAYOUT change, never a flow change. */
    onMove?: (moved: FlowLayout) => void;
    onSelect?: (key: string | null) => void;
    /** The step the inspector shows, selected here too. Left out where nothing is inspected. */
    selected?: string | null;
    /** The approver's view: nothing moves. */
    readOnly?: boolean;
    /** Test seam: the mounted editor. */
    onEditorReady?: (editor: Editor) => void;
}

export function stepShapeId(key: string): TLShapeId {
    return createShapeId(`step:${key}`);
}

function edgeShapeId(e: { from: string; to: string }): TLShapeId {
    return createShapeId(`edge:${e.from}->${e.to}`);
}

const EDGE_COLOR: Record<string, 'grey' | 'green' | 'red'> = { added: 'green', removed: 'red' };

export function AgentFlowCanvas({
    nodes,
    edges,
    layout,
    onMove,
    onSelect,
    selected,
    readOnly,
    onEditorReady,
}: AgentFlowCanvasProps) {
    const [editor, setEditor] = useState<Editor | null>(null);
    const onMoveRef = useRef(onMove);
    const onSelectRef = useRef(onSelect);
    useEffect(() => {
        onMoveRef.current = onMove;
        onSelectRef.current = onSelect;
    }, [onMove, onSelect]);

    const handleMount = useCallback(
        (ed: Editor) => {
            // Only the sync deletes. A deletion from a gesture or a key would
            // remove a step from the drawing and not from the flow.
            ed.sideEffects.registerBeforeDeleteHandler('shape', (_shape, source) => (source === 'remote' ? undefined : false));
            setEditor(ed);
            onEditorReady?.(ed);
        },
        [onEditorReady],
    );

    // Draw the flow: create, update or remove shapes so the page shows exactly
    // these steps and connections at these positions.
    const framed = useRef(false);
    useEffect(() => {
        if (!editor) return;
        const inView = (id: TLShapeId) => {
            const box = editor.getShapePageBounds(id);
            return box !== undefined && editor.getViewportPageBounds().contains(box);
        };
        // The steps this draw puts somewhere: new ones, and ones in view that move.
        const placed: TLShapeId[] = [];
        // A REMOTE change to tldraw: the flow arriving, not the person drawing.
        // That is what tells the two apart below, where a flag held for the
        // length of the sync could not: tldraw calls its listeners on the next
        // frame. It also keeps the sync out of tldraw's undo, which would take
        // a step out of the drawing and leave it in the flow.
        editor.store.mergeRemoteChanges(() => {
            // Writable for the sync, read-only (or not) after it. tldraw drops
            // every create, update and delete while the instance is read-only,
            // so a sync run with the diff's read-only still set — the switch
            // back to editing, or any redraw of the diff — would change nothing
            // and leave the previous drawing on the page.
            editor.updateInstanceState({ isReadonly: false });
            editor.run(() => {
                const wantedSteps = new Set(nodes.map((n) => stepShapeId(n.key)));
                const wantedEdges = new Set(edges.map((e) => edgeShapeId(e)));
                const stale = editor
                    .getCurrentPageShapes()
                    .filter((s) => !wantedSteps.has(s.id) && !wantedEdges.has(s.id))
                    .map((s) => s.id);
                if (stale.length > 0) editor.deleteShapes(stale);

                for (const n of nodes) {
                    const id = stepShapeId(n.key);
                    const at = layout[n.key] ?? { x: 0, y: 0 };
                    const props = {
                        w: AGENT_FLOW_NODE_W,
                        h: AGENT_FLOW_NODE_H,
                        stepKey: n.key,
                        kind: n.kind,
                        label: n.label,
                        detail: n.detail,
                        problems: n.problems,
                        change: n.change,
                        replay: n.replay ?? '',
                        replayNote: n.replayNote ?? '',
                    };
                    const existing = editor.getShape<AgentFlowNodeShape>(id);
                    if (!existing) {
                        editor.createShape<AgentFlowNodeShape>({ id, type: AGENT_FLOW_NODE_SHAPE_TYPE, x: at.x, y: at.y, props });
                        placed.push(id);
                    } else if (
                        existing.x !== at.x ||
                        existing.y !== at.y ||
                        JSON.stringify(existing.props) !== JSON.stringify(props)
                    ) {
                        if ((existing.x !== at.x || existing.y !== at.y) && inView(id)) placed.push(id);
                        editor.updateShape<AgentFlowNodeShape>({ id, type: AGENT_FLOW_NODE_SHAPE_TYPE, x: at.x, y: at.y, props });
                    }
                }

                for (const e of edges) {
                    const from = layout[e.from];
                    const to = layout[e.to];
                    if (!from || !to) continue;
                    const sx = from.x + AGENT_FLOW_NODE_W;
                    const sy = from.y + AGENT_FLOW_NODE_H / 2;
                    const shape = {
                        id: edgeShapeId(e),
                        type: 'arrow' as const,
                        x: sx,
                        y: sy,
                        props: {
                            start: { x: 0, y: 0 },
                            end: { x: to.x - sx, y: to.y + AGENT_FLOW_NODE_H / 2 - sy },
                            dash: 'dashed' as const,
                            color: EDGE_COLOR[e.change] ?? ('grey' as const),
                            size: 's' as const,
                        },
                    };
                    if (editor.getShape(shape.id)) editor.updateShape(shape);
                    else editor.createShape(shape);
                }
            });
            editor.updateInstanceState({ isReadonly: readOnly === true });
        });

        // Show the whole flow when its first steps are drawn, and again when the
        // flow puts a step where the person cannot see it: one added from the
        // palette, one a new connection moves along, another version opened, the
        // diff's removed steps. A view that still shows them is the person's own,
        // and is left alone. The framing never goes above full size: a flow of
        // one step used to fill the canvas, and the next was drawn beyond its edge.
        if (placed.length > 0 && (!framed.current || !placed.every(inView))) framed.current = frameVisibleContent(editor);
    }, [editor, nodes, edges, layout, readOnly]);

    // A person's move → a layout change, all the boxes they moved at once.
    // Nothing else is reported: the sync's own changes are remote ones.
    useEffect(() => {
        if (!editor) return;
        return editor.store.listen(
            ({ changes }) => {
                const moved: FlowLayout = {};
                for (const [before, after] of Object.values(changes.updated)) {
                    if (after.typeName !== 'shape' || after.type !== AGENT_FLOW_NODE_SHAPE_TYPE) continue;
                    if (before.typeName !== 'shape' || (before.x === after.x && before.y === after.y)) continue;
                    moved[(after as AgentFlowNodeShape).props.stepKey] = { x: after.x, y: after.y };
                }
                if (Object.keys(moved).length > 0) onMoveRef.current?.(moved);
            },
            { scope: 'document', source: 'user' },
        );
    }, [editor]);

    // Selection, both ways: a box selected here opens in the inspector, and a
    // step the inspector opens (one just added) or closes (a save, a removal) is
    // selected or let go here. `agreed` is the step both sides last held. When
    // the two were allowed to differ, a box still selected on the canvas could
    // not be opened by clicking it: to tldraw nothing had changed.
    const agreed = useRef<string | null>(null);
    useEffect(() => {
        if (!editor) return;
        return editor.store.listen(() => {
            const only = editor.getOnlySelectedShape();
            const key = only && only.type === AGENT_FLOW_NODE_SHAPE_TYPE ? (only as AgentFlowNodeShape).props.stepKey : null;
            if (key !== agreed.current) {
                agreed.current = key;
                onSelectRef.current?.(key);
            }
        });
    }, [editor]);
    useEffect(() => {
        if (!editor || selected === undefined || selected === agreed.current) return;
        agreed.current = selected;
        editor.run(() => (selected === null ? editor.selectNone() : editor.select(stepShapeId(selected))), { history: 'ignore' });
    }, [editor, selected]);

    const connections = useMemo((): AgentFlowConnection[] => {
        const byKey = new Map(nodes.map((n) => [n.key, n]));
        return edges.map((e) => ({
            shapeId: edgeShapeId(e),
            from: e.from,
            to: e.to,
            fromLabel: byKey.get(e.from)?.label ?? e.from,
            toLabel: byKey.get(e.to)?.label ?? e.to,
            leavesCheckpoint: byKey.get(e.from)?.kind === 'checkpoint',
        }));
    }, [nodes, edges]);

    return (
        <div className="h-full w-full" data-tldraw-agent-flow="true" data-process-canvas="true">
            <AgentFlowConnectionsContext.Provider value={connections}>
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
            </AgentFlowConnectionsContext.Provider>
        </div>
    );
}
