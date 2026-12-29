/**
 * Where a symbol's terminals are on the canvas, and which terminal a conductor
 * end is at (Islestone module A34a; Islestone's
 * `src/lib/electrical/geometry.ts`, sub-phase 4.6a, same licensor; its
 * `docs/electrical.md`, "Conductors"; its 4.6 map, "Conductors and their
 * binding").
 *
 * tldraw places a shape at `(x, y)` and turns it by `rotation` about that
 * point; a terminal sits at `(tx·w, ty·h)` in the symbol's box. The editor's
 * terminal binding (`islestone-terminal`) moves a bound conductor end to its
 * terminal with these, the conductor tool joins an end to the terminal within
 * `TERMINAL_JOIN_RADIUS`, and the starter places its conductors on them. A
 * symbol turns in 90° steps (`snapQuarterTurn`).
 *
 * Client-safe and pure.
 */
import { CORE_PITCH, splitCoreTerminalId, symbolTerminals, SYSTEM_CORES } from './multi-line';
import { electricalSize, TERMINAL_JOIN_RADIUS, type ElectricalValues, type LineStyle, type TerminalSpec, type TerminalSystem } from './spec';

/**
 * How a conductor is drawn by what it carries: the dash of a protective earth
 * or data conductor, and the line weight (a three-phase LV circuit heavier
 * than DC or single-phase, an MV circuit (4.6f) heavier still). One table for
 * the canvas (`electrical-tldraw.tsx`) and the pack's PDF (4.6g,
 * `src/lib/pdf/electrical-drawing.ts`).
 */
export const CONDUCTOR_DASH: Record<TerminalSystem, string | undefined> = { DC: undefined, AC1: undefined, AC3: undefined, PE: '6 4', DATA: '2 4', MV: undefined };
export const CONDUCTOR_WEIGHT: Record<TerminalSystem, number> = { DC: 2, AC1: 2, AC3: 3, PE: 2, DATA: 2, MV: 4 };

export interface Point {
    x: number;
    y: number;
}

/** A placed symbol as far as its geometry goes. */
export interface PlacedSymbol {
    id: string;
    x: number;
    y: number;
    rotation: number;
    props: { symbol: string } & ElectricalValues;
}

const HALF_PI = Math.PI / 2;

/** The nearest whole quarter turn to `rotation`, in [0, 2π). */
export function snapQuarterTurn(rotation: number): number {
    if (!Number.isFinite(rotation)) return 0;
    const quarters = Math.round(rotation / HALF_PI);
    const wrapped = ((quarters % 4) + 4) % 4;
    return wrapped * HALF_PI;
}

/** A point in the symbol's box (its own space) on the canvas, through its position and rotation. */
export function toPage(symbol: Pick<PlacedSymbol, 'x' | 'y' | 'rotation'>, local: Point): Point {
    const cos = Math.cos(symbol.rotation);
    const sin = Math.sin(symbol.rotation);
    return { x: symbol.x + local.x * cos - local.y * sin, y: symbol.y + local.x * sin + local.y * cos };
}

/** A terminal's point in the symbol's own space. */
export function terminalLocal(symbol: Pick<PlacedSymbol, 'props'>, terminal: Pick<TerminalSpec, 'x' | 'y'>): Point {
    const { w, h } = electricalSize(symbol.props);
    return { x: terminal.x * w, y: terminal.y * h };
}

/** Every terminal of a symbol with its point on the canvas (its cores on a multi-line drawing, 4.6h). */
export function terminalPagePoints(symbol: PlacedSymbol, lineStyle: LineStyle = 'singleLine'): Array<TerminalSpec & { page: Point }> {
    return symbolTerminals(symbol.props, lineStyle).map((terminal) => ({ ...terminal, page: toPage(symbol, terminalLocal(symbol, terminal)) }));
}

/** One terminal's point on the canvas, or `null` when the symbol has no such terminal. */
export function terminalPagePoint(symbol: PlacedSymbol, terminalId: string, lineStyle: LineStyle = 'singleLine'): Point | null {
    const terminal = symbolTerminals(symbol.props, lineStyle).find((tm) => tm.id === terminalId);
    return terminal ? toPage(symbol, terminalLocal(symbol, terminal)) : null;
}

/**
 * The terminal nearest `point` within `radius` among `symbols`, or `null`.
 * Ties go to the earlier symbol in the list, then the earlier terminal.
 */
export function nearestTerminal(
    symbols: readonly PlacedSymbol[],
    point: Point,
    radius: number = TERMINAL_JOIN_RADIUS,
    lineStyle: LineStyle = 'singleLine',
): { symbolId: string; terminalId: string; page: Point; distance: number } | null {
    let best: { symbolId: string; terminalId: string; page: Point; distance: number } | null = null;
    for (const symbol of symbols) {
        for (const terminal of terminalPagePoints(symbol, lineStyle)) {
            const distance = Math.hypot(terminal.page.x - point.x, terminal.page.y - point.y);
            if (distance <= radius && (!best || distance < best.distance)) best = { symbolId: symbol.id, terminalId: terminal.id, page: terminal.page, distance };
        }
    }
    return best;
}

/** A conductor's place among the cores of its circuit on a multi-line drawing: the first of two, the third of four. */
export interface CorePlace {
    index: number;
    of: number;
}

/** The place of a conductor of this system joined to these terminals; `null` where none of them is one of its cores. */
export function corePlace(system: TerminalSystem, terminalIds: readonly string[]): CorePlace | null {
    const cores = SYSTEM_CORES[system];
    for (const id of terminalIds) {
        const { core } = splitCoreTerminalId(id);
        const index = core ? cores.indexOf(core) : -1;
        if (index >= 0) return { index, of: cores.length };
    }
    return null;
}

/**
 * The points a conductor is drawn through, in its own space: straight, or
 * orthogonal (down, across, down: a single-line diagram's usual route). The
 * cores of one circuit turn at heights `CORE_PITCH` apart, closer where the
 * route is short, so their runs across do not lie on one line; the order of the
 * heights follows the way the route goes, so that no core crosses another.
 */
export function conductorPath(start: Point, end: Point, route: 'straight' | 'orthogonal', place: CorePlace | null = null): Point[] {
    if (route === 'straight' || start.x === end.x || start.y === end.y) return [start, end];
    let midY = (start.y + end.y) / 2;
    if (place) {
        const pitch = Math.min(CORE_PITCH, Math.abs(end.y - start.y) / (place.of + 1));
        midY += (place.index - (place.of - 1) / 2) * pitch * ((end.x > start.x) === (end.y > start.y) ? -1 : 1);
    }
    return [start, { x: start.x, y: midY }, { x: end.x, y: midY }, end];
}

/** The height of one line of a conductor's name. */
const NAME_LINE = 13;

/**
 * Where a conductor's name starts (its baseline): beside the middle of its
 * route. The cores of one circuit lie a few units apart, so their names are
 * written under one another, past the last core, whichever side that is on.
 */
export function conductorNamePoint(points: readonly Point[], place: CorePlace | null = null): Point {
    const first = points[0]!;
    const last = points[points.length - 1]!;
    const mid = points[Math.floor((points.length - 1) / 2)]!;
    const next = points[Math.floor((points.length - 1) / 2) + 1] ?? mid;
    const at = { x: (mid.x + next.x) / 2 + 6, y: (mid.y + next.y) / 2 - 4 };
    if (!place) return at;
    const others = place.of - 1;
    const clear = others * CORE_PITCH;
    if (Math.abs(next.y - mid.y) >= Math.abs(next.x - mid.x)) return { x: at.x + clear, y: at.y + (place.index - others / 2) * NAME_LINE };
    // Above a run across. Turned cores are read from the height they turn about; straight ones lie at heights of their own.
    if (points.length > 2) return { x: at.x, y: (first.y + last.y) / 2 - 4 - clear - (others - place.index) * NAME_LINE };
    return { x: at.x, y: at.y - clear - (others - place.index) * (NAME_LINE + CORE_PITCH) };
}
