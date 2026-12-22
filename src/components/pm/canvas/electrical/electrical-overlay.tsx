/**
 * What an electrical design's tools draw over the canvas (Islestone module A34e;
 * Islestone keeps them in its `CanvasEditor.tsx`, sub-phases 4.6c and 4.6e, same
 * licensor), the same size at any zoom:
 *
 *   - a "!" at the top right of each shape a check's warning is about;
 *   - the line "Set scale" measures, while it is dragged and until the person
 *     uses it or lets it go.
 *
 * Never exported (an export draws shapes only) and hidden from assistive
 * technology: the side panel says the same in words. The panel is loaded on
 * demand (`ElectricalDesign.tsx`), so what it and tldraw's own parts share is
 * here. tldraw's hooks are handed in by `CanvasEditor.tsx`, the one door to it.
 */
import { createContext, useContext } from 'react';
import type * as TL from 'tldraw';

import type { MeasuredLine } from './electrical-tldraw';

export interface ElectricalMarks {
    /** The shapes a warning is about, by id. */
    warned: ReadonlySet<string>;
    line: MeasuredLine | null;
}
export const ElectricalMarksContext = createContext<ElectricalMarks | null>(null);

/** Who hears what the measuring tool draws, by editor. */
export type MeasureListener = (line: MeasuredLine | null, done: boolean) => void;
export const MEASURE_LISTENERS = new WeakMap<object, MeasureListener>();

const WARNING = 'var(--content-warning)';
const PAPER = 'var(--bg-default)';

export function createElectricalOverlay({ useEditor, useValue }: Pick<typeof TL, 'useEditor' | 'useValue'>) {
    return function ElectricalOverlay() {
        const marks = useContext(ElectricalMarksContext);
        const editor = useEditor();
        const drawn = useValue(
            'electrical marks',
            () =>
                marks && {
                    zoom: editor.getZoomLevel(),
                    at: [...marks.warned].flatMap((id) => {
                        const box = editor.getShapePageBounds(id as TL.TLShapeId);
                        return box ? [{ id, x: box.maxX, y: box.minY }] : [];
                    }),
                },
            [editor, marks],
        );
        if (!marks || !drawn || (drawn.at.length === 0 && !marks.line)) return null;
        const px = 1 / drawn.zoom;
        const r = 8 * px;
        return (
            <svg aria-hidden="true" style={{ position: 'absolute', left: 0, top: 0, overflow: 'visible', pointerEvents: 'none' }}>
                {drawn.at.map((m) => (
                    <g key={m.id} transform={`translate(${m.x} ${m.y})`} data-testid="electrical-marker" data-shape-id={m.id}>
                        <circle r={r} fill={WARNING} stroke={PAPER} strokeWidth={1.5 * px} />
                        <text y={r * 0.45} textAnchor="middle" fontSize={r * 1.3} fontWeight={700} fill={PAPER}>
                            !
                        </text>
                    </g>
                ))}
                {marks.line && (
                    <g data-testid="electrical-measure-line">
                        <line x1={marks.line.from.x} y1={marks.line.from.y} x2={marks.line.to.x} y2={marks.line.to.y} stroke={WARNING} strokeWidth={2 * px} strokeDasharray={`${6 * px} ${4 * px}`} />
                        {[marks.line.from, marks.line.to].map((end, i) => (
                            <circle key={i} cx={end.x} cy={end.y} r={4 * px} fill={WARNING} />
                        ))}
                    </g>
                )}
            </svg>
        );
    };
}
