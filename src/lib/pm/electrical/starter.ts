/**
 * The "Solar single-line diagram" starter (Islestone module A34a; Islestone's
 * `src/lib/electrical/starter.ts`, sub-phase 4.6a, same licensor; its owner
 * decision 412; its `docs/electrical.md`, "The starter"): a constant in code,
 * not a template model. One string, one inverter, a distribution board, a
 * bidirectional meter and the grid connection point, in one column, power
 * flowing down the page (the spec's single-line rule), each pair joined by a
 * conductor whose ends are bound to the two terminals they sit on.
 *
 * Pure and client-safe: it answers the records the person's editor creates
 * on a new, empty electrical design canvas (`CanvasEditor`), so they are the
 * person's own edit, attributed and stored like any other. Every shape and
 * binding is valid under the canvas schema (the starter's unit test parses
 * each one), and every conductor end sits exactly on its terminal.
 */
import { terminalPagePoint, type Point } from './geometry';
import {
    CONDUCTOR_SHAPE_TYPE,
    ELECTRICAL_SHAPE_TYPE,
    TERMINAL_BINDING_TYPE,
    type ConductorShapeProps,
    type ElectricalShapeProps,
    type TerminalBindingProps,
    type TerminalSystem,
} from './spec';

export interface StarterShape {
    id: string;
    type: typeof ELECTRICAL_SHAPE_TYPE | typeof CONDUCTOR_SHAPE_TYPE;
    x: number;
    y: number;
    rotation: number;
    props: ElectricalShapeProps | ConductorShapeProps;
}

export interface StarterBinding {
    id: string;
    type: typeof TERMINAL_BINDING_TYPE;
    fromId: string;
    toId: string;
    props: TerminalBindingProps;
}

export interface Starter {
    shapes: StarterShape[];
    bindings: StarterBinding[];
}

/** The symbols, top to bottom, with their place relative to the starter's origin (each box's top-left). */
const SYMBOLS: ReadonlyArray<{ key: string; x: number; y: number; props: ElectricalShapeProps }> = [
    { key: 'string', x: -50, y: 0, props: { symbol: 'pv-string', designation: 'PV1', modulesInSeries: 10 } },
    { key: 'inverter', x: -50, y: 160, props: { symbol: 'inverter', designation: 'INV1', mpptInputs: 1, acConnection: 'AC1' } },
    { key: 'board', x: -80, y: 340, props: { symbol: 'distribution-board', designation: 'DB1', ways: 4, acSystem: 'AC1' } },
    { key: 'meter', x: -100, y: 500, props: { symbol: 'meter', designation: 'M1', meterRole: 'bidirectional', acSystem: 'AC1' } },
    { key: 'grid', x: -110, y: 660, props: { symbol: 'grid-connection', designation: 'GRID', acSystem: 'AC1' } },
];

/** The conductors: from one symbol's terminal to the next one's. */
const CONDUCTORS: ReadonlyArray<{ from: [string, string]; to: [string, string]; system: TerminalSystem; designation: string }> = [
    { from: ['string', 'dc'], to: ['inverter', 'mppt-1'], system: 'DC', designation: 'W1' },
    { from: ['inverter', 'ac'], to: ['board', 'in'], system: 'AC1', designation: 'W2' },
    { from: ['board', 'way-1'], to: ['meter', 'a'], system: 'AC1', designation: 'W3' },
    { from: ['meter', 'b'], to: ['grid', 'supply'], system: 'AC1', designation: 'W4' },
];

/**
 * The starter's records around `origin` (the top of its column), with ids
 * from `newId`. Throws only if the table above names a terminal its symbol
 * does not have (a unit test holds it).
 */
export function solarStarter(origin: Point, newId: (kind: 'shape' | 'binding') => string): Starter {
    const placed = new Map<string, { id: string; x: number; y: number; props: ElectricalShapeProps }>();
    const shapes: StarterShape[] = [];
    for (const s of SYMBOLS) {
        const shape = { id: newId('shape'), x: origin.x + s.x, y: origin.y + s.y, props: s.props };
        placed.set(s.key, shape);
        shapes.push({ id: shape.id, type: ELECTRICAL_SHAPE_TYPE, x: shape.x, y: shape.y, rotation: 0, props: s.props });
    }
    const bindings: StarterBinding[] = [];
    const pointOf = ([key, terminalId]: [string, string]): { symbolId: string; terminalId: string; at: Point } => {
        const symbol = placed.get(key);
        const at = symbol ? terminalPagePoint({ ...symbol, rotation: 0 }, terminalId) : null;
        if (!symbol || !at) throw new Error(`The starter names a terminal its symbol does not have: ${key}/${terminalId}`);
        return { symbolId: symbol.id, terminalId, at };
    };
    for (const c of CONDUCTORS) {
        const from = pointOf(c.from);
        const to = pointOf(c.to);
        const id = newId('shape');
        const props: ConductorShapeProps = {
            start: { x: 0, y: 0 },
            end: { x: to.at.x - from.at.x, y: to.at.y - from.at.y },
            route: 'orthogonal',
            system: c.system,
            designation: c.designation,
        };
        shapes.push({ id, type: CONDUCTOR_SHAPE_TYPE, x: from.at.x, y: from.at.y, rotation: 0, props });
        bindings.push({ id: newId('binding'), type: TERMINAL_BINDING_TYPE, fromId: id, toId: from.symbolId, props: { end: 'start', terminalId: from.terminalId } });
        bindings.push({ id: newId('binding'), type: TERMINAL_BINDING_TYPE, fromId: id, toId: to.symbolId, props: { end: 'end', terminalId: to.terminalId } });
    }
    return { shapes, bindings };
}
