/**
 * The checks a multi-line drawing makes possible, and how the single-line checks
 * read one (Islestone module A34a; Islestone's
 * `src/lib/electrical/checks/cores.ts`, sub-phase 4.6h, same licensor; its owner
 * decision 404; the 4.6 map's "Electrical rule checks on connectivity": "In a
 * multi-line drawing only (4.6h; decision 404): polarity reversed (+ to −), and
 * a phase conductor to a neutral terminal"; its `docs/electrical.md`, "The
 * multi-line view").
 *
 *   - **Polarity reversed**: a conductor joining a `+` core to a `−` core.
 *   - **Phase to neutral**: a conductor joining a line core (L, L1, L2, L3)
 *     to a neutral core.
 *
 * Each is a fact about one conductor's two ends, read from the cores its
 * bindings name; a chain is judged conductor by conductor, since inside a
 * symbol a core conducts only to the cores of the same name. A conductor
 * joining two different phases (L1 to L2) is not judged: the map names no
 * such rule (an owner question in the map's "Rules no decision names
 * (4.6h, as built)").
 *
 * **The single-line reading** (`singleLineReading`): the map's calculations
 * and the circuit-level connectivity rules (a string on two inputs,
 * different strings on one input) are 4.6c's and 4.6f's, written for one
 * terminal per circuit. On a multi-line drawing they read the drawing with
 * every core read as the terminal it was made from (`dc.plus` as `dc`), so
 * the same functions judge the same circuits and no formula or figure
 * changes; with `oneConductorPerCircuit`, the conductors joining the same
 * two terminals with one system are read as one circuit, its first core by
 * id (4.6c's voltage drop judges a circuit, and its cut would otherwise
 * find the other cores and read a loop).
 *
 * Client-safe and pure.
 */
import { splitCoreTerminalId, terminalLabel } from '../multi-line';
import { CONDUCTOR_SHAPE_TYPE, TERMINAL_BINDING_TYPE, type TerminalSpec } from '../spec';
import type { ElectricalCheckId, ElectricalCheckResult } from './catalogue';
import { splitTerminalKey, terminalAt, terminalKey, type DrawingBinding, type DrawingShape, type ElectricalDrawing, type ElectricalGraph, type TerminalKey } from './graph';

const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** A terminal key read as the single-line terminal its core was made from. */
function parentKey(key: TerminalKey): TerminalKey {
    const { symbolId, terminalId } = splitTerminalKey(key);
    return terminalKey(symbolId, splitCoreTerminalId(terminalId).parent);
}

/**
 * The single-line reading of a multi-line drawing's graph (module docblock):
 * its shapes as drawn (less the extra cores of a circuit when
 * `oneConductorPerCircuit`), each conductor's ends bound to the single-line
 * terminals their cores were made from. The ends are the graph's, so the
 * store path's rule (one binding an end, on a terminal the symbol has) is
 * applied once, on the multi-line drawing.
 */
export function singleLineReading(graph: ElectricalGraph, drawing: ElectricalDrawing, options: { oneConductorPerCircuit: boolean }): ElectricalDrawing {
    const dropped = new Set<string>();
    if (options.oneConductorPerCircuit) {
        const seen = new Set<string>();
        for (const c of [...graph.conductors.values()].sort(byId)) {
            if (!c.ends.start || !c.ends.end) continue;
            const circuit = [c.system, ...[parentKey(c.ends.start), parentKey(c.ends.end)].sort()].join('|');
            if (seen.has(circuit)) dropped.add(c.id);
            else seen.add(circuit);
        }
    }
    const shapes: DrawingShape[] = drawing.shapes.filter((s) => !(s.type === CONDUCTOR_SHAPE_TYPE && dropped.has(s.id)));
    const bindings: DrawingBinding[] = [];
    for (const c of [...graph.conductors.values()].sort(byId)) {
        if (dropped.has(c.id)) continue;
        for (const end of ['start', 'end'] as const) {
            const key = c.ends[end];
            if (!key) continue;
            const { symbolId, terminalId } = splitTerminalKey(parentKey(key));
            bindings.push({ id: `${c.id}|${end}`, type: TERMINAL_BINDING_TYPE, fromId: c.id, toId: symbolId, props: { end, terminalId } });
        }
    }
    return { shapes, bindings, lineStyle: 'singleLine' };
}

function result(check: ElectricalCheckId, subjects: readonly string[], terminalId: string, start: TerminalSpec, end: TerminalSpec): ElectricalCheckResult {
    const unique = [...new Set(subjects)];
    return {
        key: [check, ...unique, terminalId, ''].join('|'),
        check,
        status: 'warning',
        subjects: unique,
        terminalId,
        inputs: [
            { name: 'startCore', value: terminalLabel(start.id) },
            { name: 'endCore', value: terminalLabel(end.id) },
        ],
        figures: [],
        limits: [],
        missing: [],
    };
}

/** Is it a line core (L, L1, L2, L3)? */
const isLine = (t: TerminalSpec) => t.phase !== undefined;

/**
 * The core checks over a multi-line drawing's graph (module docblock): one
 * warning a conductor whose ends join a `+` core to a `−` core, or a line
 * core to a neutral one, about the conductor and both symbols, its terminal
 * the end's core it was drawn to.
 */
export function coreChecks(graph: ElectricalGraph): ElectricalCheckResult[] {
    const results: ElectricalCheckResult[] = [];
    for (const c of [...graph.conductors.values()].sort(byId)) {
        if (!c.ends.start || !c.ends.end) continue;
        const a = terminalAt(graph, c.ends.start);
        const b = terminalAt(graph, c.ends.end);
        if (!a || !b) continue;
        const subjects = [c.id, a.symbol.id, b.symbol.id];
        const pa = a.terminal.polarity;
        const pb = b.terminal.polarity;
        if (pa && pb && pa !== pb) results.push(result('polarityReversed', subjects, b.terminal.id, a.terminal, b.terminal));
        else if ((isLine(a.terminal) && b.terminal.neutral) || (a.terminal.neutral && isLine(b.terminal))) {
            results.push(result('phaseToNeutral', subjects, b.terminal.id, a.terminal, b.terminal));
        }
    }
    return results;
}

