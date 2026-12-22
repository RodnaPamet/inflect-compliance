/**
 * The electrical symbols' drawings (Islestone module A34d; Islestone's
 * `src/components/canvas/electrical/symbols.tsx`, sub-phase 4.6a, same licensor;
 * its owner decisions 402 and 403; its `docs/electrical.md`, "The symbols"). The
 * module's own SVG, following the conventions of IEC 60617 (a PV
 * generator's box with its diagonal and incoming light, a converter's diagonal
 * with "=" and "~", a switch's blade with a cross for a circuit breaker and a
 * half circle for a contactor, the earth's three falling bars, a meter's circle,
 * and a transformer's two overlapping windings, switchgear's busbar
 * with a switching device on each way, a relay's box with its measured quantity
 * and a dashed line for a mechanical link): the pattern alone; no file of IEC's
 * or of any symbol collection was copied, traced or converted (decision 402).
 *
 * One drawing per symbol of `ELECTRICAL_SYMBOLS` (`src/lib/pm/electrical/spec.ts`),
 * in the symbol's own box (its size from the spec), in `currentColor` so it
 * follows the canvas's theme in both colour schemes. Each terminal is drawn
 * where the spec puts it, on the box's outline, with a short lead into the
 * body and a small open circle a conductor's end joins; the drawing never
 * places a terminal of its own. The few letters a drawing holds are IEC's
 * qualifying symbols (`GLYPHS`), not copy.
 *
 * No tldraw: the shape util (`electrical-tldraw.tsx`), the palette and the
 * rendered tests all draw through `ElectricalSymbolGlyph`.
 */
import type { ReactNode } from 'react';

import { CORE_LABELS, coreOf, symbolTerminals } from '@/lib/pm/electrical/multi-line';
import { electricalSize, electricalTerminals, type ElectricalSymbolId, type ElectricalValues, type LineStyle, type TerminalSpec } from '@/lib/pm/electrical/spec';

/** The qualifying symbols a drawing writes (IEC 60617's letters and unit, not English). */
const GLYPHS = { energy: 'kWh', generator: 'G', vehicle: 'EV', residual: 'I∆', relay: 'I>' } as const;

/** How far the body sits inside the box: the leads cross this margin. */
export const SYMBOL_INSET = 12;
const TERMINAL_RADIUS = 3;
/** A multi-line drawing's core: a smaller circle, `CORE_PITCH` apart, and its name (IEC 60445's `+`, `L1`, `N`) beside it. */
const CORE_RADIUS = 2;
const CORE_LABEL_SIZE = 5;

interface Box {
    w: number;
    h: number;
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    cx: number;
    cy: number;
}

const stroke = { stroke: 'currentColor', strokeWidth: 2, fill: 'none', strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

const L = (x1: number, y1: number, x2: number, y2: number, key?: string) => <line key={key} x1={x1} y1={y1} x2={x2} y2={y2} {...stroke} />;
const R = (x: number, y: number, w: number, h: number, key?: string) => <rect key={key} x={x} y={y} width={w} height={h} {...stroke} />;
const C = (cx: number, cy: number, r: number, key?: string) => <circle key={key} cx={cx} cy={cy} r={r} {...stroke} />;
const P = (d: string, key?: string) => <path key={key} d={d} {...stroke} />;
const T = (x: number, y: number, text: string, size = 12) => (
    <text x={x} y={y} fontSize={size} fill="currentColor" textAnchor="middle" dominantBaseline="central" fontFamily="inherit">
        {text}
    </text>
);

/** The converter's box: its diagonal, then a mark top-left and one bottom-right. */
function converter(b: Box, topLeft: 'dc' | 'ac', bottomRight: 'dc' | 'ac'): ReactNode {
    const mark = (kind: 'dc' | 'ac', x: number, y: number, key: string) =>
        kind === 'dc' ? (
            <g key={key}>
                {L(x - 8, y - 3, x + 8, y - 3)}
                {L(x - 8, y + 3, x + 8, y + 3)}
            </g>
        ) : (
            P(`M ${x - 9} ${y} q 4.5 -7 9 0 t 9 0`, key)
        );
    return (
        <>
            {R(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0)}
            {L(b.x0, b.y1, b.x1, b.y0)}
            {mark(topLeft, b.x0 + (b.x1 - b.x0) * 0.28, b.y0 + (b.y1 - b.y0) * 0.26, 'tl')}
            {mark(bottomRight, b.x0 + (b.x1 - b.x0) * 0.72, b.y0 + (b.y1 - b.y0) * 0.74, 'br')}
        </>
    );
}

/** A PV cell's box: its diagonal and two arrows of light falling on it from the top left. */
function pvCell(x: number, y: number, w: number, h: number, key: string): ReactNode {
    return (
        <g key={key}>
            {R(x, y, w, h)}
            {L(x, y + h, x + w, y)}
            {L(x - 6, y - 8, x + 2, y)}
            {P(`M ${x - 1} ${y} h 3 v -3`)}
            {L(x + 4, y - 10, x + 12, y - 2)}
            {P(`M ${x + 9} ${y - 2} h 3 v -3`)}
        </g>
    );
}

/** A switch's blade (open), with what the fixed contact carries: nothing, a breaker's cross, a contactor's half circle. */
function blade(b: Box, contact: 'none' | 'breaker' | 'contactor'): ReactNode {
    const top = b.cy - 12;
    const pivot = b.cy + 14;
    return (
        <>
            {L(b.cx, b.y0, b.cx, top)}
            {L(b.cx, pivot, b.cx, b.y1)}
            {L(b.cx, pivot, b.cx - 13, top - 4)}
            {contact === 'none' && L(b.cx - 6, top, b.cx + 6, top)}
            {contact === 'breaker' && (
                <>
                    {L(b.cx - 5, top - 5, b.cx + 5, top + 5)}
                    {L(b.cx - 5, top + 5, b.cx + 5, top - 5)}
                </>
            )}
            {contact === 'contactor' && P(`M ${b.cx - 6} ${top} a 6 6 0 0 0 12 0`)}
        </>
    );
}

/** The residual current sensor: a ring round the circuit below the blade, and its qualifying symbol. */
function residual(b: Box): ReactNode {
    const y = b.y1 - 6;
    return (
        <>
            <ellipse cx={b.cx} cy={y} rx={9} ry={4} {...stroke} />
            {T(b.cx + 3, b.y0 - 2, GLYPHS.residual, 9)}
        </>
    );
}

/** IEC's earth: three bars, each shorter than the one above. */
function earth(cx: number, y: number): ReactNode {
    return (
        <>
            {L(cx - 12, y, cx + 12, y)}
            {L(cx - 8, y + 5, cx + 8, y + 5)}
            {L(cx - 4, y + 10, cx + 4, y + 10)}
        </>
    );
}

const DRAWINGS: Record<ElectricalSymbolId, (b: Box, v: ElectricalValues, terminals: TerminalSpec[]) => ReactNode> = {
    'pv-module': (b) => pvCell(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0, 'cell'),
    'pv-string': (b) => {
        const w = (b.x1 - b.x0 - 12) / 2;
        return (
            <>
                {pvCell(b.x0, b.y0 + 6, w, b.y1 - b.y0 - 6, 'a')}
                {pvCell(b.x1 - w, b.y0 + 6, w, b.y1 - b.y0 - 6, 'b')}
                <line x1={b.x0 + w} y1={b.cy + 3} x2={b.x1 - w} y2={b.cy + 3} {...stroke} strokeDasharray="2 3" />
            </>
        );
    },
    'pv-array': (b) => {
        const w = (b.x1 - b.x0 - 8) / 2;
        const h = (b.y1 - b.y0 - 14) / 2;
        return (
            <>
                {pvCell(b.x0, b.y0 + 6, w, h, 'a')}
                {pvCell(b.x1 - w, b.y0 + 6, w, h, 'b')}
                {pvCell(b.x0, b.y1 - h, w, h, 'c')}
                {pvCell(b.x1 - w, b.y1 - h, w, h, 'd')}
            </>
        );
    },
    optimiser: (b) => converter(b, 'dc', 'dc'),
    'combiner-box': (b, _v, terminals) => (
        <>
            {R(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0)}
            {L(b.x0 + 6, b.cy, b.x1 - 6, b.cy)}
            {terminals.filter((t) => t.y === 0).map((t) => L(t.x * b.w, b.y0, t.x * b.w, b.cy, t.id))}
            {L(b.cx, b.cy, b.cx, b.y1)}
        </>
    ),
    fuse: (b) => (
        <>
            {R(b.cx - 7, b.y0 + 8, 14, b.y1 - b.y0 - 16)}
            {L(b.cx, b.y0, b.cx, b.y1)}
        </>
    ),
    isolator: (b) => blade(b, 'none'),
    spd: (b) => (
        <>
            {L(b.cx, b.y0, b.cx, b.y0 + 8)}
            {R(b.cx - 8, b.y0 + 8, 16, b.y1 - b.y0 - 26)}
            {P(`M ${b.cx - 12} ${b.y1 - 14} L ${b.cx - 4} ${b.y1 - 14} L ${b.cx + 8} ${b.y0 + 4}`)}
            {L(b.cx, b.y1 - 18, b.cx, b.y1 - 8)}
            {earth(b.cx, b.y1 - 8)}
        </>
    ),
    inverter: (b) => converter(b, 'dc', 'ac'),
    'hybrid-inverter': (b) => (
        <>
            {converter(b, 'dc', 'ac')}
            {L(b.x0 + 5, b.y1 - 16, b.x0 + 17, b.y1 - 16)}
            {L(b.x0 + 8, b.y1 - 11, b.x0 + 14, b.y1 - 11)}
        </>
    ),
    'charge-controller': (b) => converter(b, 'dc', 'dc'),
    battery: (b) => {
        const plates = [b.cy - 9, b.cy - 3, b.cy + 3, b.cy + 9];
        return (
            <>
                {L(b.cx, b.y0, b.cx, plates[0]!)}
                {plates.map((y, i) => (i % 2 === 0 ? L(b.cx - 18, y, b.cx + 18, y, `p${i}`) : <line key={`p${i}`} x1={b.cx - 9} y1={y} x2={b.cx + 9} y2={y} {...stroke} strokeWidth={4} />))}
                {L(b.cx - 22, b.y0 + 2, b.cx - 14, b.y0 + 2)}
                {L(b.cx - 18, b.y0 - 2, b.cx - 18, b.y0 + 6)}
            </>
        );
    },
    breaker: (b) => blade(b, 'breaker'),
    rcd: (b) => (
        <>
            {blade(b, 'none')}
            {residual(b)}
        </>
    ),
    rcbo: (b) => (
        <>
            {blade(b, 'breaker')}
            {residual(b)}
        </>
    ),
    contactor: (b) => blade(b, 'contactor'),
    'changeover-switch': (b, _v, terminals) => {
        const [first, second] = terminals.filter((t) => t.y === 0);
        const top = b.cy - 10;
        return (
            <>
                {first && L(first.x * b.w, b.y0, first.x * b.w, top)}
                {second && L(second.x * b.w, b.y0, second.x * b.w, top)}
                {L(b.cx, b.cy + 12, b.cx, b.y1)}
                {first && L(b.cx, b.cy + 12, first.x * b.w + 2, top + 1)}
            </>
        );
    },
    'distribution-board': (b, _v, terminals) => (
        <>
            {R(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0)}
            <line x1={b.x0 + 6} y1={b.cy} x2={b.x1 - 6} y2={b.cy} {...stroke} strokeWidth={4} />
            {L(b.cx, b.y0, b.cx, b.cy)}
            {terminals.filter((t) => t.y === 1).map((t) => L(t.x * b.w, b.cy, t.x * b.w, b.y1, t.id))}
        </>
    ),
    busbar: (b, _v, terminals) => (
        <>
            <line x1={b.x0} y1={b.cy} x2={b.x1} y2={b.cy} {...stroke} strokeWidth={5} />
            {terminals.filter((t) => t.y === 1).map((t) => L(t.x * b.w, b.cy, t.x * b.w, b.y1, t.id))}
        </>
    ),
    meter: (b, v) => {
        const r = Math.min(b.x1 - b.x0, b.y1 - b.y0) / 2;
        return (
            <>
                {C(b.cx, b.cy, r)}
                {T(b.cx, b.cy - 5, GLYPHS.energy, 11)}
                {v.meterRole === 'bidirectional' && P(`M ${b.cx - 10} ${b.cy + 9} h 20 m -4 -3 l 4 3 l -4 3 m -12 -6 l -4 3 l 4 3`)}
                {L(b.cx, b.y0, b.cx, b.cy - r)}
                {L(b.cx, b.cy + r, b.cx, b.y1)}
            </>
        );
    },
    'current-transformer': (b) => (
        <>
            {L(b.cx, b.y0, b.cx, b.y1)}
            {C(b.cx, b.cy, 11)}
            {L(b.cx + 11, b.cy, b.x1, b.cy)}
        </>
    ),
    'monitoring-device': (b) => (
        <>
            {R(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0)}
            {P(`M ${b.x0 + 6} ${b.y1 - 6} L ${b.cx - 6} ${b.cy + 2} L ${b.cx + 2} ${b.cy + 6} L ${b.x1 - 6} ${b.y0 + 6}`)}
        </>
    ),
    'grid-connection': (b, v) => {
        const r = Math.min(b.x1 - b.x0, b.y1 - b.y0) / 2;
        const phases = v.acSystem === 'AC1' ? 1 : 3;
        return (
            <>
                {C(b.cx, b.cy, r)}
                {P(`M ${b.cx - 12} ${b.cy} q 6 -10 12 0 t 12 0`)}
                {L(b.cx, b.y0, b.cx, b.cy - r)}
                {Array.from({ length: phases }, (_, i) => L(b.cx - 4, 5 + i * 3 + 2, b.cx + 4, 5 + i * 3 - 2, `ph${i}`))}
            </>
        );
    },
    generator: (b) => {
        const r = Math.min(b.x1 - b.x0, b.y1 - b.y0) / 2;
        return (
            <>
                {C(b.cx, b.cy, r)}
                {T(b.cx, b.cy - 4, GLYPHS.generator, 14)}
                {P(`M ${b.cx - 8} ${b.cy + 9} q 4 -6 8 0 t 8 0`)}
                {L(b.cx, b.cy + r, b.cx, b.y1)}
            </>
        );
    },
    load: (b) => (
        <>
            {L(b.cx, b.y0, b.cx, b.y0 + 6)}
            {P(`M ${b.x0 + 4} ${b.y0 + 6} H ${b.x1 - 4} L ${b.cx} ${b.y1} Z`)}
        </>
    ),
    'ev-charger': (b) => (
        <>
            {R(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0)}
            {T(b.cx, b.y0 + 13, GLYPHS.vehicle, 11)}
            {C(b.cx, b.cy + 9, 9)}
            {C(b.cx - 3.5, b.cy + 9, 1.5)}
            {C(b.cx + 3.5, b.cy + 9, 1.5)}
        </>
    ),
    // Medium voltage.
    'mv-transformer': (b) => {
        const r = Math.min(b.x1 - b.x0, b.y1 - b.y0) / 2 - 8;
        const top = b.cy - r * 0.6;
        const bottom = b.cy + r * 0.6;
        return (
            <>
                {L(b.cx, b.y0, b.cx, top - r)}
                {C(b.cx, top, r, 'lv')}
                {C(b.cx, bottom, r, 'mv')}
                {L(b.cx, bottom + r, b.cx, b.y1)}
            </>
        );
    },
    'ring-main-unit': (b, v, terminals) => (
        <>
            {R(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0)}
            <line x1={b.x0 + 6} y1={b.cy} x2={b.x1 - 6} y2={b.cy} {...stroke} strokeWidth={4} />
            {terminals
                .filter((t) => t.y === 0)
                .map((t) => (
                    <g key={t.id}>
                        {L(t.x * b.w, b.y0, t.x * b.w, b.y0 + 6)}
                        {L(t.x * b.w, b.cy - 6, t.x * b.w - 7, b.y0 + 8)}
                        {L(t.x * b.w, b.cy - 6, t.x * b.w, b.cy)}
                    </g>
                ))}
            {terminals
                .filter((t) => t.y === 1)
                .map((t) => (
                    <g key={t.id}>
                        {L(t.x * b.w, b.cy, t.x * b.w, b.y1)}
                        {v.feederProtection === 'fuse'
                            ? R(t.x * b.w - 4, b.cy + 6, 8, b.y1 - b.cy - 12)
                            : (
                                  <>
                                      {L(t.x * b.w - 4, b.cy + 8, t.x * b.w + 4, b.cy + 16)}
                                      {L(t.x * b.w - 4, b.cy + 16, t.x * b.w + 4, b.cy + 8)}
                                  </>
                              )}
                    </g>
                ))}
        </>
    ),
    'mv-switchgear': (b, _v, terminals) => (
        <>
            {R(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0)}
            <line x1={b.x0 + 6} y1={b.cy - 2} x2={b.x1 - 6} y2={b.cy - 2} {...stroke} strokeWidth={3} />
            <line x1={b.x0 + 6} y1={b.cy + 2} x2={b.x1 - 6} y2={b.cy + 2} {...stroke} strokeWidth={3} />
            {terminals
                .filter((t) => t.y === 0 || t.y === 1)
                .map((t) => {
                    const x = t.x * b.w;
                    const near = t.y === 0 ? b.y0 : b.y1;
                    const mid = (near + b.cy) / 2;
                    return (
                        <g key={t.id}>
                            {L(x, near, x, b.cy)}
                            {L(x - 4, mid - 4, x + 4, mid + 4)}
                            {L(x - 4, mid + 4, x + 4, mid - 4)}
                        </g>
                    );
                })}
        </>
    ),
    'mv-circuit-breaker': (b) => (
        <>
            {blade(b, 'breaker')}
            <line x1={b.x0} y1={b.cy} x2={b.cx - 7} y2={b.cy} {...stroke} strokeDasharray="3 3" />
        </>
    ),
    'mv-current-transformer': (b) => (
        <>
            <line x1={b.cx} y1={b.y0} x2={b.cx} y2={b.y1} {...stroke} strokeWidth={3} />
            {C(b.cx, b.cy - 6, 10)}
            {C(b.cx, b.cy + 6, 10)}
            {L(b.cx + 10, b.cy, b.x1, b.cy)}
        </>
    ),
    'protection-relay': (b) => (
        <>
            {R(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0)}
            {T(b.cx, b.cy, GLYPHS.relay, 12)}
        </>
    ),
    'mv-grid-connection': (b) => {
        const r = Math.min(b.x1 - b.x0, b.y1 - b.y0) / 2;
        return (
            <>
                {C(b.cx, b.cy, r)}
                {P(`M ${b.cx - 12} ${b.cy - 5} q 6 -10 12 0 t 12 0`)}
                {P(`M ${b.cx - 12} ${b.cy + 5} q 6 -10 12 0 t 12 0`)}
                <line x1={b.cx} y1={b.y0} x2={b.cx} y2={b.cy - r} {...stroke} strokeWidth={4} />
            </>
        );
    },
    'earth-electrode': (b) => (
        <>
            {L(b.cx, b.y0, b.cx, b.cy)}
            {earth(b.cx, b.cy)}
        </>
    ),
    'earthing-terminal': (b, _v, terminals) => (
        <>
            <line x1={b.x0} y1={b.cy - 4} x2={b.x1} y2={b.cy - 4} {...stroke} strokeWidth={4} />
            {terminals.map((t) => L(t.x * b.w, b.y0, t.x * b.w, b.cy - 4, t.id))}
            {L(b.cx, b.cy - 4, b.cx, b.y1 - 6)}
            {L(b.cx - 8, b.y1 - 6, b.cx + 8, b.y1 - 6)}
        </>
    ),
};

/** The lead from a terminal on the box's outline into the body's margin. */
function leadOf(t: TerminalSpec, w: number, h: number): [number, number, number, number] {
    const x = t.x * w;
    const y = t.y * h;
    if (t.y === 0) return [x, 0, x, SYMBOL_INSET];
    if (t.y === 1) return [x, h, x, h - SYMBOL_INSET];
    if (t.x === 0) return [0, y, SYMBOL_INSET, y];
    return [w, y, w - SYMBOL_INSET, y];
}

export interface ElectricalSymbolGlyphProps {
    /** The symbol's props as stored: its symbol, and the values its size, terminals and drawing read. */
    props: { symbol: ElectricalSymbolId } & ElectricalValues;
    /** Draw the terminals' open circles (the canvas does; the palette's icons do not). */
    terminals?: boolean;
    /** The terminal a conductor end being dragged would join, drawn filled. */
    highlightTerminal?: string | null;
    /** The drawing's line style: on a multi-line drawing each live terminal is drawn as its cores, each named. */
    lineStyle?: LineStyle;
}

/** Where a core's name goes: just outside the box, beyond its terminal's edge. */
function coreLabelAt(t: TerminalSpec, w: number, h: number): { x: number; y: number; anchor: 'middle' | 'start' | 'end' } {
    if (t.y === 0) return { x: t.x * w, y: -2, anchor: 'middle' };
    if (t.y === 1) return { x: t.x * w, y: h + CORE_LABEL_SIZE + 1, anchor: 'middle' };
    if (t.x === 0) return { x: -3, y: t.y * h + CORE_LABEL_SIZE / 2, anchor: 'end' };
    return { x: w + 3, y: t.y * h + CORE_LABEL_SIZE / 2, anchor: 'start' };
}

/**
 * One symbol's drawing in its own box (`0 0 w h`): the body, a lead from
 * each terminal and, unless asked not to, each terminal's open circle
 * (`data-terminal`, the terminal's id; `data-system`, what it carries).
 */
export function ElectricalSymbolGlyph({ props, terminals: drawTerminals = true, highlightTerminal = null, lineStyle = 'singleLine' }: ElectricalSymbolGlyphProps) {
    const { w, h } = electricalSize(props);
    // The body is drawn from the single-line terminals whatever the line style; the leads and circles are the drawing's own (its cores).
    const single = electricalTerminals(props);
    const terminals = lineStyle === 'multiLine' ? symbolTerminals(props, lineStyle) : single;
    const box: Box = { w, h, x0: SYMBOL_INSET, y0: SYMBOL_INSET, x1: w - SYMBOL_INSET, y1: h - SYMBOL_INSET, cx: w / 2, cy: h / 2 };
    const drawing = DRAWINGS[props.symbol];
    return (
        <g data-symbol={props.symbol} data-width={w} data-height={h} data-line-style={lineStyle}>
            <g data-part="body">{drawing(box, props, single)}</g>
            <g data-part="leads">
                {terminals.map((t) => {
                    const [x1, y1, x2, y2] = leadOf(t, w, h);
                    return <line key={t.id} x1={x1} y1={y1} x2={x2} y2={y2} {...stroke} strokeWidth={coreOf(t) ? 1 : stroke.strokeWidth} />;
                })}
            </g>
            {drawTerminals && (
                <g data-part="terminals">
                    {terminals.map((t) => {
                        const core = coreOf(t);
                        const r = core ? CORE_RADIUS : TERMINAL_RADIUS;
                        const label = core ? coreLabelAt(t, w, h) : null;
                        return (
                            <g key={t.id}>
                                <circle
                                    data-terminal={t.id}
                                    data-system={t.system}
                                    {...(core ? { 'data-core': core } : {})}
                                    cx={t.x * w}
                                    cy={t.y * h}
                                    r={highlightTerminal === t.id ? r + 1.5 : r}
                                    stroke="currentColor"
                                    strokeWidth={core ? 1 : 1.5}
                                    fill={highlightTerminal === t.id ? 'currentColor' : 'var(--color-background, transparent)'}
                                />
                                {core && label && (
                                    <text x={label.x} y={label.y} fontSize={CORE_LABEL_SIZE} textAnchor={label.anchor} fill="currentColor" fontFamily="inherit" aria-hidden="true">
                                        {CORE_LABELS[core]}
                                    </text>
                                )}
                            </g>
                        );
                    })}
                </g>
            )}
        </g>
    );
}

/** A symbol drawn small for the palette: its drawing scaled into `size`, no terminals. */
export function ElectricalSymbolIcon({ symbol, size = 28 }: { symbol: ElectricalSymbolId; size?: number }) {
    const { w, h } = electricalSize({ symbol });
    const pad = 4;
    return (
        <svg width={size} height={size} viewBox={`${-pad} ${-pad} ${w + pad * 2} ${h + pad * 2}`} aria-hidden="true" focusable="false" className="text-content-default">
            <ElectricalSymbolGlyph props={{ symbol }} terminals={false} />
        </svg>
    );
}
