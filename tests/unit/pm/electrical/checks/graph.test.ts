/**
 * The electrical connectivity graph (Islestone module A34a; Islestone's
 * `tests/unit/electrical/checks/graph.test.ts`, sub-phase 4.6c, same licensor;
 * `src/lib/pm/electrical/checks/graph.ts`): built from the records alone,
 * bindings kept by the store path's rule, nets joined through conductors and
 * never through a symbol, the same graph and the same walk whatever order the
 * records come in, and nothing it cannot read ever thrown on.
 */
import fc from 'fast-check';

import { buildElectricalGraph, splitTerminalKey, terminalKey, walk, type ElectricalDrawing } from '@/lib/pm/electrical/checks/graph';
import { runElectricalChecks } from '@/lib/pm/electrical/checks/run';
import { ELECTRICAL_SYMBOL_IDS, TERMINAL_BINDING_TYPE, type TerminalSystem } from '@/lib/pm/electrical/spec';
import { drawing } from '../../../../helpers/pm-electrical-drawing';

/** A string through a fuse and an isolator into an inverter, and the inverter's AC to a board. */
function chain(): ElectricalDrawing {
    return drawing()
        .symbol('shape:pv', 'pv-string', { modulesInSeries: 10 })
        .symbol('shape:fuse', 'fuse')
        .symbol('shape:iso', 'isolator')
        .symbol('shape:inv', 'inverter', { mpptInputs: 1, acConnection: 'AC1' })
        .symbol('shape:db', 'distribution-board', { ways: 2, acSystem: 'AC1' })
        .wire('shape:w1', ['shape:pv', 'dc'], ['shape:fuse', 'a'], 'DC')
        .wire('shape:w2', ['shape:fuse', 'b'], ['shape:iso', 'a'], 'DC')
        .wire('shape:w3', ['shape:iso', 'b'], ['shape:inv', 'mppt-1'], 'DC')
        .wire('shape:w4', ['shape:inv', 'ac'], ['shape:db', 'in'], 'AC1')
        .build();
}

const shuffled = <T>(items: readonly T[], order: readonly number[]) => [...items].map((item, i) => ({ item, k: order[i % order.length]! * 1000 + i })).sort((a, b) => a.k - b.k).map((x) => x.item);

describe('buildElectricalGraph', () => {
    it('reads symbols, conductors and their bound ends', () => {
        const graph = buildElectricalGraph(chain());
        expect([...graph.symbols.keys()]).toEqual(['shape:db', 'shape:fuse', 'shape:inv', 'shape:iso', 'shape:pv']);
        expect(graph.conductors.get('shape:w3')!.ends).toEqual({ start: terminalKey('shape:iso', 'b'), end: terminalKey('shape:inv', 'mppt-1') });
        expect(graph.attached.get(terminalKey('shape:fuse', 'a'))).toEqual(['shape:w1']);
    });

    it('joins terminals into nets through conductors only, never through a symbol', () => {
        const graph = buildElectricalGraph(chain());
        const net = (key: string) => graph.netOf.get(key);
        expect(net(terminalKey('shape:pv', 'dc'))).toBe(net(terminalKey('shape:fuse', 'a')));
        expect(net(terminalKey('shape:fuse', 'a'))).not.toBe(net(terminalKey('shape:fuse', 'b')));
        expect(graph.nets).toHaveLength(4);
    });

    it("crosses a symbol only where the walk's caller allows, by the spec's joins", () => {
        const graph = buildElectricalGraph(chain());
        const start = [terminalKey('shape:inv', 'mppt-1')];
        const none = walk(graph, start, { crosses: () => false });
        expect([...none].sort()).toEqual([terminalKey('shape:inv', 'mppt-1'), terminalKey('shape:iso', 'b')]);
        const all = walk(graph, start, { crosses: (s) => s.symbol !== 'inverter' });
        expect(all.has(terminalKey('shape:pv', 'dc'))).toBe(true);
        // The inverter is not crossed, so its AC side is not reached.
        expect(all.has(terminalKey('shape:db', 'in'))).toBe(false);
        // A cut conductor is not walked.
        const cut = walk(graph, start, { crosses: (s) => s.symbol !== 'inverter', without: 'shape:w2' });
        expect(cut.has(terminalKey('shape:pv', 'dc'))).toBe(false);
    });

    it("keeps a binding by the store path's rule: the first by id for an end, on a terminal the symbol has", () => {
        const base = drawing().symbol('shape:a', 'fuse').symbol('shape:b', 'fuse').wire('shape:w', ['shape:a', 'b'], ['shape:b', 'a'], 'DC').build();
        const extra = [
            // A later binding for the same end: ignored.
            { id: 'binding:9999', type: TERMINAL_BINDING_TYPE, fromId: 'shape:w', toId: 'shape:b', props: { end: 'end', terminalId: 'b' } },
            // A terminal the symbol does not have: ignored.
            { id: 'binding:0000', type: TERMINAL_BINDING_TYPE, fromId: 'shape:w', toId: 'shape:a', props: { end: 'start', terminalId: 'mppt-9' } },
            // Another binding type: ignored.
            { id: 'binding:00000', type: 'arrow', fromId: 'shape:w', toId: 'shape:a', props: { terminal: 'start' } },
        ];
        const graph = buildElectricalGraph({ shapes: base.shapes, bindings: [...base.bindings, ...extra] });
        expect(graph.conductors.get('shape:w')!.ends).toEqual({ start: terminalKey('shape:a', 'b'), end: terminalKey('shape:b', 'a') });
    });

    it('leaves out records it does not understand', () => {
        const graph = buildElectricalGraph({
            shapes: [
                { id: 'shape:x', type: 'islestone-electrical', props: { symbol: 'not-a-symbol' } },
                { id: 'shape:y', type: 'islestone-conductor', props: { system: 'HV' } },
                { id: 'shape:z', type: 'geo', props: {} },
            ],
            bindings: [{ id: 'binding:a', type: TERMINAL_BINDING_TYPE, fromId: 'shape:y', toId: 'shape:x', props: null }],
        });
        expect(graph.symbols.size).toBe(0);
        expect(graph.conductors.size).toBe(0);
        expect(graph.nets).toEqual([]);
    });

    it('splits a terminal key back into its symbol and terminal', () => {
        expect(splitTerminalKey(terminalKey('shape:a', 'way-2'))).toEqual({ symbolId: 'shape:a', terminalId: 'way-2' });
    });

    // A random drawing: some symbols of any kind, conductors between random terminals.
    const symbolArb = fc.record({ symbol: fc.constantFrom(...ELECTRICAL_SYMBOL_IDS), values: fc.dictionary(fc.constantFrom('modulesInSeries', 'mpptInputs', 'ways', 'inputs', 'system', 'acSystem'), fc.oneof(fc.integer({ min: -3, max: 6 }), fc.constantFrom('DC', 'AC1', 'AC3', 'x'))) });
    const drawingArb = fc
        .record({
            symbols: fc.array(symbolArb, { minLength: 1, maxLength: 8 }),
            wires: fc.array(
                fc.record({
                    from: fc.option(fc.tuple(fc.nat(), fc.constantFrom('dc', 'a', 'b', 'in', 'out', 'ac', 'mppt-1', 'mppt-2', 'way-1', 'supply', 'pe', 'line', 'in-1', 'nope'))),
                    to: fc.option(fc.tuple(fc.nat(), fc.constantFrom('dc', 'a', 'b', 'in', 'out', 'ac', 'mppt-1', 'way-2', 'supply', 'pe', 'battery', 'in-2'))),
                    system: fc.constantFrom('DC', 'AC1', 'AC3', 'PE', 'DATA' as const),
                }),
                { maxLength: 12 },
            ),
            order: fc.array(fc.nat({ max: 50 }), { minLength: 1, maxLength: 30 }),
        })
        .map(({ symbols, wires, order }) => {
            const d = drawing();
            symbols.forEach((s, i) => d.symbol(`shape:s${i}`, s.symbol, s.values));
            const at = (end: [number, string] | null): [string, string] | null => (end ? [`shape:s${end[0] % symbols.length}`, end[1]] : null);
            wires.forEach((w, i) => d.wire(`shape:w${i}`, at(w.from), at(w.to), w.system as TerminalSystem));
            return { built: d.build(), order };
        });

    it('never throws, and gives the same graph and the same results whatever order the records come in', () => {
        fc.assert(
            fc.property(drawingArb, ({ built, order }) => {
                const a = buildElectricalGraph(built);
                const b = buildElectricalGraph({ shapes: shuffled(built.shapes, order), bindings: shuffled(built.bindings, [...order].reverse()) });
                expect(b.nets).toEqual(a.nets);
                expect([...b.conductors.values()]).toEqual([...a.conductors.values()]);
                const ra = runElectricalChecks(built, { minDesignTempC: -10 });
                const rb = runElectricalChecks({ shapes: shuffled(built.shapes, order), bindings: shuffled(built.bindings, order) }, { minDesignTempC: -10 });
                expect(rb).toEqual(ra);
                // Every net holds terminals of the drawing's own symbols.
                for (const net of a.nets) for (const key of net) expect(a.symbols.has(splitTerminalKey(key).symbolId)).toBe(true);
            }),
        );
    });
});
