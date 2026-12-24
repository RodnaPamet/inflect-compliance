/**
 * The connectivity graph of an electrical design (Islestone module A34a;
 * Islestone's `src/lib/electrical/checks/graph.ts`, sub-phase 4.6c, same
 * licensor; the 4.6 map's "Connectivity" and "Electrical rule checks on
 * connectivity"; owner decisions 404, 406 and 407; its `docs/electrical.md`,
 * "Checks").
 *
 * Built from the drawing's records alone (its symbols, its conductors and the
 * terminal bindings joining a conductor's ends to symbols' terminals), by one
 * pure function the browser runs on every change and any later server reader
 * runs on the same records; never stored. Positions play no part: a
 * conductor joins two terminals only through its bindings, so moving a symbol
 * changes nothing here.
 *
 *   - A terminal is named by its key, `<symbolId>#<terminalId>`.
 *   - A binding is kept by the store path's rule (`projection.ts`): its
 *     conductor and symbol on the drawing, a terminal the symbol has, the
 *     first binding by id for each end. Any other is ignored here as there.
 *   - A net is the terminals joined by conductors directly (a conductor's two
 *     ends, and every conductor on one terminal), never through a symbol.
 *   - Inside a symbol, the spec's `joins` say which terminals conduct to each
 *     other (a fuse's two ends, a board's incomer and its ways); `walk`
 *     crosses a symbol only where its caller allows.
 *
 * On a multi-line drawing (4.6h, `lineStyle`) a symbol's terminals are its
 * cores and its joins join a core to the cores of the same name
 * (`multi-line.ts`), so a net is one core's.
 *
 * Every list is in id order, so the graph and every check built on it are the
 * same whatever order the records come in. Client-safe and pure.
 */
import { symbolJoins, symbolTerminals } from '../multi-line';
import {
    CONDUCTOR_SHAPE_TYPE,
    ELECTRICAL_SHAPE_TYPE,
    isElectricalSymbolId,
    TERMINAL_BINDING_TYPE,
    TERMINAL_SYSTEMS,
    type ElectricalSymbolId,
    type LineStyle,
    type TerminalSpec,
    type TerminalSystem,
} from '../spec';

/** A shape record as the checks read it (the editor's, the store path's or a test's). */
export interface DrawingShape {
    id: string;
    type: string;
    props: unknown;
}
/** A binding record as the checks read it. */
export interface DrawingBinding {
    id: string;
    type: string;
    fromId: string;
    toId: string;
    props: unknown;
}
export interface ElectricalDrawing {
    shapes: readonly DrawingShape[];
    bindings: readonly DrawingBinding[];
    /** The drawing's line style (4.6h, `meta.lineStyle`): single-line when absent; on a multi-line drawing a symbol's terminals are its cores (`multi-line.ts`). */
    lineStyle?: LineStyle;
}

export type ConductorEnd = 'start' | 'end';
export type TerminalKey = string;

export interface GraphSymbol {
    id: string;
    symbol: ElectricalSymbolId;
    values: Readonly<Record<string, unknown>>;
    terminals: readonly TerminalSpec[];
    /** The terminal ids each terminal conducts to inside the symbol (its join group, itself left out). */
    joined: ReadonlyMap<string, readonly string[]>;
}
export interface GraphConductor {
    id: string;
    system: TerminalSystem;
    values: Readonly<Record<string, unknown>>;
    ends: Readonly<Record<ConductorEnd, TerminalKey | null>>;
}

export interface ElectricalGraph {
    symbols: ReadonlyMap<string, GraphSymbol>;
    conductors: ReadonlyMap<string, GraphConductor>;
    /** The conductors bound to each terminal, in id order; a terminal with none is absent. */
    attached: ReadonlyMap<TerminalKey, readonly string[]>;
    /** The nets (terminals joined directly by conductors), each in key order; the index is the net's. */
    nets: readonly (readonly TerminalKey[])[];
    netOf: ReadonlyMap<TerminalKey, number>;
}

export function terminalKey(symbolId: string, terminalId: string): TerminalKey {
    return `${symbolId}#${terminalId}`;
}
/** A key's symbol and terminal ids (a symbol id holds no `#`). */
export function splitTerminalKey(key: TerminalKey): { symbolId: string; terminalId: string } {
    const at = key.lastIndexOf('#');
    return { symbolId: key.slice(0, at), terminalId: key.slice(at + 1) };
}

const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function symbolOf(shape: DrawingShape, lineStyle: LineStyle): GraphSymbol | null {
    if (shape.type !== ELECTRICAL_SHAPE_TYPE || !isObject(shape.props) || !isElectricalSymbolId(shape.props.symbol)) return null;
    const values = shape.props;
    const symbol = shape.props.symbol;
    const terminals = symbolTerminals({ ...values, symbol }, lineStyle);
    const ids = new Set(terminals.map((t) => t.id));
    const joined = new Map<string, string[]>();
    for (const group of symbolJoins({ ...values, symbol }, lineStyle)) {
        const members = group.filter((id) => ids.has(id));
        for (const id of members) joined.set(id, [...(joined.get(id) ?? []), ...members.filter((m) => m !== id)]);
    }
    return { id: shape.id, symbol, values, terminals, joined };
}

function conductorOf(shape: DrawingShape): Omit<GraphConductor, 'ends'> | null {
    if (shape.type !== CONDUCTOR_SHAPE_TYPE || !isObject(shape.props)) return null;
    const system = shape.props.system;
    if (typeof system !== 'string' || !(TERMINAL_SYSTEMS as readonly string[]).includes(system)) return null;
    return { id: shape.id, system: system as TerminalSystem, values: shape.props };
}

/** Build the graph of a drawing (pure; never throws on records it does not understand, which it leaves out). */
export function buildElectricalGraph(drawing: ElectricalDrawing): ElectricalGraph {
    const symbols = new Map<string, GraphSymbol>();
    const conductorBase = new Map<string, Omit<GraphConductor, 'ends'>>();
    for (const shape of [...drawing.shapes].filter((s) => s && typeof s.id === 'string').sort(byId)) {
        if (symbols.has(shape.id) || conductorBase.has(shape.id)) continue;
        const symbol = symbolOf(shape, drawing.lineStyle ?? 'singleLine');
        if (symbol) {
            symbols.set(shape.id, symbol);
            continue;
        }
        const conductor = conductorOf(shape);
        if (conductor) conductorBase.set(shape.id, conductor);
    }
    // The store path's rule: one binding for each end, the first by id, on a terminal its symbol has.
    const ends = new Map<string, Record<ConductorEnd, TerminalKey | null>>();
    for (const id of conductorBase.keys()) ends.set(id, { start: null, end: null });
    for (const binding of [...drawing.bindings].filter((b) => b && typeof b.id === 'string').sort(byId)) {
        if (binding.type !== TERMINAL_BINDING_TYPE || !isObject(binding.props)) continue;
        const end = binding.props.end;
        const terminalId = binding.props.terminalId;
        const of = ends.get(binding.fromId);
        const symbol = symbols.get(binding.toId);
        if (!of || !symbol || (end !== 'start' && end !== 'end') || typeof terminalId !== 'string') continue;
        if (of[end] !== null || !symbol.terminals.some((t) => t.id === terminalId)) continue;
        of[end] = terminalKey(symbol.id, terminalId);
    }
    const conductors = new Map<string, GraphConductor>();
    const attached = new Map<TerminalKey, string[]>();
    for (const [id, base] of conductorBase) {
        const at = ends.get(id)!;
        conductors.set(id, { ...base, ends: at });
        for (const key of new Set([at.start, at.end])) {
            if (key) attached.set(key, [...(attached.get(key) ?? []), id]);
        }
    }
    // Nets: union-find over each conductor's two bound ends.
    const parent = new Map<TerminalKey, TerminalKey>();
    const find = (k: TerminalKey): TerminalKey => {
        let root = k;
        while (parent.get(root) !== root) root = parent.get(root)!;
        let at = k;
        while (parent.get(at) !== root) {
            const next = parent.get(at)!;
            parent.set(at, root);
            at = next;
        }
        return root;
    };
    for (const key of attached.keys()) parent.set(key, key);
    for (const c of conductors.values()) {
        if (c.ends.start && c.ends.end) {
            const a = find(c.ends.start);
            const b = find(c.ends.end);
            if (a !== b) parent.set(a < b ? b : a, a < b ? a : b);
        }
    }
    const groups = new Map<TerminalKey, TerminalKey[]>();
    for (const key of [...attached.keys()].sort()) {
        const root = find(key);
        groups.set(root, [...(groups.get(root) ?? []), key]);
    }
    const nets = [...groups.values()].sort((a, b) => (a[0]! < b[0]! ? -1 : 1));
    const netOf = new Map<TerminalKey, number>();
    nets.forEach((net, i) => net.forEach((key) => netOf.set(key, i)));
    return { symbols, conductors, attached, nets, netOf };
}

/** A terminal's symbol and spec, or `null`. */
export function terminalAt(graph: ElectricalGraph, key: TerminalKey): { symbol: GraphSymbol; terminal: TerminalSpec } | null {
    const { symbolId, terminalId } = splitTerminalKey(key);
    const symbol = graph.symbols.get(symbolId);
    const terminal = symbol?.terminals.find((t) => t.id === terminalId);
    return symbol && terminal ? { symbol, terminal } : null;
}

export interface WalkOptions {
    /** May the walk cross this symbol from one of its terminals to the ones joined to it? */
    crosses: (symbol: GraphSymbol, fromTerminalId: string) => boolean;
    /** The terminals of one symbol a crossing may reach from `fromTerminalId` (its join group by default). */
    reach?: (symbol: GraphSymbol, fromTerminalId: string) => readonly string[];
    /** A conductor the walk must not use (a voltage drop's cut). */
    without?: string;
    /** A terminal the walk reaches but goes no further from (an MPPT input, when tracing one string's own branch). */
    stops?: (key: TerminalKey) => boolean;
}

/**
 * Every terminal reachable from `starts`: along conductors, and across a
 * symbol where `crosses` allows, to the terminals joined to the one entered.
 * Breadth first, in key order, so the answer never depends on record order.
 */
export function walk(graph: ElectricalGraph, starts: readonly TerminalKey[], options: WalkOptions): Set<TerminalKey> {
    const seen = new Set<TerminalKey>();
    const queue = [...starts].sort();
    for (const key of queue) seen.add(key);
    for (let head = 0; head < queue.length; head += 1) {
        const key = queue[head]!;
        if (options.stops?.(key) && !starts.includes(key)) continue;
        const next: TerminalKey[] = [];
        for (const id of graph.attached.get(key) ?? []) {
            if (id === options.without) continue;
            const c = graph.conductors.get(id)!;
            for (const other of [c.ends.start, c.ends.end]) if (other && other !== key) next.push(other);
        }
        const at = terminalAt(graph, key);
        if (at && options.crosses(at.symbol, at.terminal.id)) {
            const reach = options.reach?.(at.symbol, at.terminal.id) ?? at.symbol.joined.get(at.terminal.id) ?? [];
            for (const id of reach) next.push(terminalKey(at.symbol.id, id));
        }
        for (const k of next.sort()) {
            if (seen.has(k)) continue;
            seen.add(k);
            queue.push(k);
        }
    }
    return seen;
}

/** The symbols a set of terminal keys belongs to, in id order. */
export function symbolsOf(graph: ElectricalGraph, keys: Iterable<TerminalKey>): GraphSymbol[] {
    const ids = new Set<string>();
    for (const key of keys) ids.add(splitTerminalKey(key).symbolId);
    return [...ids].sort().map((id) => graph.symbols.get(id)).filter((s): s is GraphSymbol => !!s);
}
