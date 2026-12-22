'use client';

/**
 * WHY A CONNECTION IS DASHED, ASKED AT THE CONNECTION (Phase 4.2 of
 * `docs/ai-architecture/langflow.md`).
 *
 * A connection is tldraw's own arrow, drawn on a canvas that takes the pointer,
 * so it can carry no tooltip and take no focus. Each one gets a help icon on its
 * midpoint instead: a real button, over the canvas, that names the two steps it
 * joins and explains on hover, focus or tap that their order is guidance. tldraw
 * leaves the keyboard alone while a button inside it has the focus, so Tab and
 * Enter work as anywhere else. It is drawn in every view of the flow, read-only
 * ones included, because it changes nothing.
 *
 * The flow arrives through `AgentFlowConnectionsContext` because tldraw takes its
 * components once, at module scope, and renders this one itself.
 */
import { createContext, type RefObject, useContext, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { type TLShapeId, useEditor, usePassThroughWheelEvents, useValue } from 'tldraw';

import { InfoTooltip } from '@/components/ui/tooltip';

/** One connection, its ends already in the words the canvas shows. */
export interface AgentFlowConnection {
    /** The arrow drawn for it: its midpoint is where the explanation sits. */
    shapeId: TLShapeId;
    from: string;
    to: string;
    fromLabel: string;
    toLabel: string;
    /** It leaves a checkpoint, whose hold on the later steps' tools IS enforced (Phase 5.1). */
    leavesCheckpoint: boolean;
}

export const AgentFlowConnectionsContext = createContext<readonly AgentFlowConnection[]>([]);

export function AgentFlowConnections() {
    const t = useTranslations('agentFlow');
    const editor = useEditor();
    const connections = useContext(AgentFlowConnectionsContext);
    const root = useRef<HTMLDivElement>(null);
    // A wheel or a pinch over an icon still pans and zooms the canvas under it.
    usePassThroughWheelEvents(root as RefObject<HTMLElement>);

    // Where each arrow's midpoint is on screen now. One scrolled out of view has
    // no icon: focusing it would scroll the canvas out from under tldraw.
    const placed = useValue(
        'agent-flow connection midpoints',
        () => {
            const { w, h } = editor.getViewportScreenBounds();
            return connections.flatMap((c) => {
                const middle = editor.getShapePageBounds(c.shapeId)?.center;
                if (!middle) return [];
                const { x, y } = editor.pageToViewport(middle);
                return x >= 0 && y >= 0 && x <= w && y <= h ? [{ ...c, x, y }] : [];
            });
        },
        [editor, connections],
    );

    return (
        <div ref={root} className="pointer-events-none absolute inset-0 overflow-hidden">
            {placed.map((c) => (
                <span
                    key={c.shapeId}
                    className="pointer-events-auto absolute flex -translate-x-1/2 -translate-y-1/2 rounded-full bg-bg-default"
                    style={{ left: c.x, top: c.y }}
                    data-testid={`agent-flow-connection-${c.from}-${c.to}`}
                >
                    <InfoTooltip
                        aria-label={t('connection.label', { from: c.fromLabel, to: c.toLabel })}
                        title={t('connection.label', { from: c.fromLabel, to: c.toLabel })}
                        content={t(c.leavesCheckpoint ? 'connection.checkpoint' : 'connection.advisory')}
                    />
                </span>
            ))}
        </div>
    );
}
