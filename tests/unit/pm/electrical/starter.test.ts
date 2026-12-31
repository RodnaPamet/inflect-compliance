/**
 * The "Solar single-line diagram" starter (Islestone module A34a; Islestone's
 * `tests/unit/electrical/starter.test.ts`, sub-phase 4.6a, same licensor; its
 * owner decision 412): a grid connection point, a bidirectional meter, a board,
 * one inverter and one string, connected, and every conductor end on the
 * terminal it is bound to.
 */
import * as Y from 'yjs';

import { projectCanvasDoc } from '@/lib/pm/canvas/projection';
import { CANVAS_RECORDS_MAP, parseCanvasRecord } from '@/lib/pm/canvas/schema';
import { terminalPagePoint } from '@/lib/pm/electrical/geometry';
import { solarStarter } from '@/lib/pm/electrical/starter';
import type { ConductorShapeProps, ElectricalShapeProps } from '@/lib/pm/electrical/spec';

import { DOCUMENT, PAGE } from '../../../fixtures/pm-canvas/records';

let n = 0;
const ids = (kind: 'shape' | 'binding') => `${kind}:starter${n++}`;
/** What tldraw gives every shape. */
const shapeBase = { typeName: 'shape', rotation: 0, isLocked: false, opacity: 1, meta: {}, parentId: 'page:page', index: 'a1' };

describe('the solar single-line diagram starter', () => {
    const starter = solarStarter({ x: 40, y: -60 }, ids);

    it('holds the five symbols decision 412 names, each once, and four conductors bound at both ends', () => {
        const symbols = starter.shapes.filter((s) => s.type === 'islestone-electrical').map((s) => (s.props as ElectricalShapeProps).symbol);
        expect(symbols.sort()).toEqual(['distribution-board', 'grid-connection', 'inverter', 'meter', 'pv-string']);
        const meter = starter.shapes.find((s) => (s.props as ElectricalShapeProps).symbol === 'meter')!;
        expect((meter.props as ElectricalShapeProps).meterRole).toBe('bidirectional');
        expect(starter.shapes.filter((s) => s.type === 'islestone-conductor')).toHaveLength(4);
        expect(starter.bindings).toHaveLength(8);
    });

    it('puts each conductor end on the terminal its binding names', () => {
        const byId = new Map(starter.shapes.map((s) => [s.id, s]));
        for (const b of starter.bindings) {
            const conductor = byId.get(b.fromId)!;
            const symbol = byId.get(b.toId)!;
            const end = (conductor.props as ConductorShapeProps)[b.props.end];
            const at = terminalPagePoint({ ...symbol, props: symbol.props as ElectricalShapeProps }, b.props.terminalId);
            expect(at).toEqual({ x: conductor.x + end.x, y: conductor.y + end.y });
        }
    });

    it('is valid under the canvas schema and kept whole by an electrical design', () => {
        const records = [...starter.shapes.map((s) => ({ ...shapeBase, ...s })), ...starter.bindings.map((b) => ({ ...b, typeName: 'binding', meta: {} }))];
        for (const r of records) expect({ id: r.id, ok: parseCanvasRecord(r).ok }).toEqual({ id: r.id, ok: true });
        const doc = new Y.Doc();
        const map = doc.getMap<unknown>(CANVAS_RECORDS_MAP);
        doc.transact(() => {
            for (const r of [DOCUMENT, PAGE, ...records]) map.set(r.id, r);
        });
        const projection = projectCanvasDoc(doc, 'electricalDesign');
        expect(Object.values(projection.drops).every((d) => d === 0)).toBe(true);
        expect(projection.content.records).toHaveLength(records.length + 2);
    });
});
