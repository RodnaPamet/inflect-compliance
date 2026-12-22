/**
 * The checks a multi-line drawing makes possible (Islestone module A34a;
 * Islestone's `tests/unit/electrical/checks/cores.test.ts`, sub-phase 4.6h, same
 * licensor; its owner decision 404; `src/lib/pm/electrical/checks/cores.ts`):
 * polarity reversed and phase to neutral, each exactly when a conductor joins
 * those cores; a core left free is "Terminal not connected"; and the single-line
 * reading, by which a multi-line drawing's circuits are judged by 4.6c's and
 * 4.6f's own functions with the same figures as the single-line drawing they
 * stand for.
 */
import fc from 'fast-check';

import { ELECTRICAL_CHECKS, IEC_60445, type ElectricalCheckResult } from '@/lib/pm/electrical/checks/catalogue';
import { coreChecks, singleLineReading } from '@/lib/pm/electrical/checks/cores';
import { buildElectricalGraph, type DrawingBinding, type ElectricalDrawing } from '@/lib/pm/electrical/checks/graph';
import { runElectricalChecks } from '@/lib/pm/electrical/checks/run';
import { coreTerminalId, symbolTerminals, SYSTEM_CORES, type CoreId } from '@/lib/pm/electrical/multi-line';
import { CONDUCTOR_SHAPE_TYPE, ELECTRICAL_SHAPE_TYPE, TERMINAL_BINDING_TYPE, type TerminalSystem } from '@/lib/pm/electrical/spec';
import { BASIS, drawing, INVERTER, MODULE } from '../../../../helpers/pm-electrical-drawing';

/**
 * The multi-line drawing a single-line one stands for: every conductor drawn
 * once a core of its terminals (`<id>~<core>`), each end bound to the core of
 * the same name; an earth or data conductor left as it is.
 */
function asMultiLine(single: ElectricalDrawing): ElectricalDrawing {
    const shapes = single.shapes.filter((s) => s.type !== CONDUCTOR_SHAPE_TYPE);
    const bindings: DrawingBinding[] = [];
    for (const c of single.shapes.filter((s) => s.type === CONDUCTOR_SHAPE_TYPE)) {
        const ends = single.bindings.filter((b) => b.fromId === c.id);
        const cores = SYSTEM_CORES[(c.props as { system: TerminalSystem }).system];
        if (cores.length === 0) {
            shapes.push(c);
            bindings.push(...ends);
            continue;
        }
        for (const core of cores) {
            const id = `${c.id}~${core}`;
            shapes.push({ ...c, id });
            for (const b of ends) {
                const props = b.props as { end: string; terminalId: string };
                bindings.push({ ...b, id: `${b.id}~${core}`, fromId: id, props: { ...props, terminalId: coreTerminalId(props.terminalId, core) } });
            }
        }
    }
    return { shapes, bindings, lineStyle: 'multiLine' };
}

/** A result with every multi-line conductor id read as the single-line conductor it stands for. */
function asSingle(r: ElectricalCheckResult): ElectricalCheckResult {
    const strip = (s: string) => s.replace(/~(plus|minus|l1|l2|l3|l|n)\b/g, '');
    return { ...r, key: strip(r.key), subjects: r.subjects.map(strip) };
}

const CABLE_DC = { lengthM: 20, crossSectionMm2: '4', material: 'Cu' };
const CABLE_AC = { lengthM: 2, crossSectionMm2: '6', material: 'Cu' };

/** Two strings on one inverter, its AC through a breaker and an RCD to a board and the grid, a combiner on the second string. */
function design(over: { ns?: number; ns2?: number; inv?: Record<string, unknown>; lengthM?: number; acSystem?: 'AC1' | 'AC3' } = {}) {
    const ac = over.acSystem ?? 'AC1';
    return drawing()
        .symbol('shape:pv1', 'pv-string', { ...MODULE, modulesInSeries: over.ns ?? 10 })
        .symbol('shape:pv2', 'pv-string', { ...MODULE, modulesInSeries: over.ns2 ?? 10 })
        .symbol('shape:inv', 'inverter', { ...INVERTER, mpptInputs: 2, acConnection: ac, maxDcAcRatio: 1.7, ...over.inv })
        .symbol('shape:cb', 'breaker', { ratedCurrentA: 25, system: ac })
        .symbol('shape:rcd', 'rcd', { rcdType: 'A', acSystem: ac })
        .symbol('shape:db', 'distribution-board', { ways: 1, acSystem: ac })
        .symbol('shape:grid', 'grid-connection', { acSystem: ac })
        .symbol('shape:earth', 'earth-electrode')
        .wire('shape:w1', ['shape:pv1', 'dc'], ['shape:inv', 'mppt-1'], 'DC', { ...CABLE_DC, lengthM: over.lengthM ?? 20 })
        .wire('shape:w2', ['shape:pv2', 'dc'], ['shape:inv', 'mppt-2'], 'DC', CABLE_DC)
        .wire('shape:w3', ['shape:inv', 'ac'], ['shape:cb', 'a'], ac, CABLE_AC)
        .wire('shape:w4', ['shape:cb', 'b'], ['shape:rcd', 'a'], ac, CABLE_AC)
        .wire('shape:w5', ['shape:rcd', 'b'], ['shape:db', 'in'], ac, CABLE_AC)
        .wire('shape:w6', ['shape:db', 'way-1'], ['shape:grid', 'supply'], ac, { ...CABLE_AC, lengthM: 10 })
        .wire('shape:pe1', ['shape:inv', 'pe'], ['shape:earth', 'pe'], 'PE', {})
        .build();
}

const shuffle = <T>(items: readonly T[], seed: number): T[] => {
    const out = [...items];
    let s = seed >>> 0 || 1;
    for (let i = out.length - 1; i > 0; i -= 1) {
        s = (s * 1103515245 + 12345) >>> 0;
        const j = s % (i + 1);
        [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
};

describe('the catalogue (4.6h)', () => {
    it('adds polarity reversed and phase to neutral as connectivity rules read from the drawing, the cores named after IEC 60445', () => {
        expect(ELECTRICAL_CHECKS.polarityReversed).toEqual({ group: 'connectivity', basis: { kind: 'drawing' } });
        expect(ELECTRICAL_CHECKS.phaseToNeutral).toEqual({ group: 'connectivity', basis: { kind: 'drawing' } });
        expect(IEC_60445).toBe('IEC 60445:2021');
    });
});

describe('the core checks', () => {
    it('finds a multi-line drawing drawn core to core free of them', () => {
        const report = runElectricalChecks(asMultiLine(design()), BASIS);
        expect(report.results.filter((r) => r.check === 'polarityReversed' || r.check === 'phaseToNeutral')).toEqual([]);
        expect(report.results.filter((r) => ELECTRICAL_CHECKS[r.check].group === 'connectivity')).toEqual([]);
    });

    it('warns of reversed polarity exactly when a conductor joins a + core to a − core, about the conductor and both symbols', () => {
        fc.assert(
            fc.property(fc.constantFrom<CoreId>('plus', 'minus'), fc.constantFrom<CoreId>('plus', 'minus'), (a, b) => {
                const d = drawing()
                    .symbol('shape:pv1', 'pv-string', MODULE)
                    .symbol('shape:inv', 'inverter', INVERTER)
                    .wire('shape:w1', ['shape:pv1', `dc.${a}`], ['shape:inv', `mppt-1.${b}`], 'DC')
                    .build();
                const results = coreChecks(buildElectricalGraph({ ...d, lineStyle: 'multiLine' }));
                if (a === b) expect(results).toEqual([]);
                else {
                    expect(results).toHaveLength(1);
                    expect(results[0]).toMatchObject({
                        check: 'polarityReversed',
                        status: 'warning',
                        subjects: ['shape:w1', 'shape:pv1', 'shape:inv'],
                        terminalId: `mppt-1.${b}`,
                        inputs: [{ name: 'startCore', value: `dc ${a === 'plus' ? '+' : '−'}` }, { name: 'endCore', value: `mppt-1 ${b === 'plus' ? '+' : '−'}` }],
                    });
                }
            }),
        );
    });

    it('warns of a phase to a neutral exactly when a conductor joins a line core to a neutral core, and not between two phases', () => {
        fc.assert(
            fc.property(fc.constantFrom<CoreId>('l1', 'l2', 'l3', 'n'), fc.constantFrom<CoreId>('l1', 'l2', 'l3', 'n'), (a, b) => {
                const d = drawing()
                    .symbol('shape:cb', 'breaker', { system: 'AC3' })
                    .symbol('shape:db', 'distribution-board', { ways: 1, acSystem: 'AC3' })
                    .wire('shape:w1', ['shape:cb', `b.${a}`], ['shape:db', `in.${b}`], 'AC3')
                    .build();
                const results = coreChecks(buildElectricalGraph({ ...d, lineStyle: 'multiLine' }));
                const mixed = (a === 'n') !== (b === 'n');
                expect(results.map((r) => r.check)).toEqual(mixed ? ['phaseToNeutral'] : []);
            }),
        );
        // A single-phase L to N, one end a three-phase board's neutral.
        const d = drawing()
            .symbol('shape:inv', 'inverter', INVERTER)
            .symbol('shape:cb', 'breaker', {})
            .wire('shape:w1', ['shape:inv', 'ac.l'], ['shape:cb', 'a.n'], 'AC1')
            .build();
        expect(coreChecks(buildElectricalGraph({ ...d, lineStyle: 'multiLine' })).map((r) => r.check)).toEqual(['phaseToNeutral']);
    });

    it('reads a core left free as "Terminal not connected" naming the core, but a three-phase neutral', () => {
        const d = drawing()
            .symbol('shape:pv1', 'pv-string', MODULE)
            .symbol('shape:inv', 'inverter', INVERTER)
            .wire('shape:w1', ['shape:pv1', 'dc.plus'], ['shape:inv', 'mppt-1.plus'], 'DC')
            .build();
        const report = runElectricalChecks({ ...d, lineStyle: 'multiLine' });
        const free = report.results.filter((r) => r.check === 'unconnectedTerminal').map((r) => `${r.subjects[0]}#${r.terminalId}`);
        expect(free).toEqual(expect.arrayContaining(['shape:pv1#dc.minus', 'shape:inv#ac.l', 'shape:inv#ac.n']));
        expect(free).not.toContain('shape:pv1#dc.plus');
        const three = drawing().symbol('shape:cb', 'breaker', { system: 'AC3' }).symbol('shape:db', 'distribution-board', { ways: 1, acSystem: 'AC3' });
        // A three-wire circuit into the breaker: its neutrals may stay free, its other end's phases may not.
        for (const core of ['l1', 'l2', 'l3'] as const) three.wire(`shape:w${core}`, ['shape:db', `way-1.${core}`], ['shape:cb', `a.${core}`], 'AC3');
        const threeWire = runElectricalChecks({ ...three.build(), lineStyle: 'multiLine' });
        expect(threeWire.results.filter((r) => r.check === 'unconnectedTerminal' && r.subjects[0] === 'shape:cb').map((r) => r.terminalId)).toEqual(['b.l1', 'b.l2', 'b.l3']);
    });

    it('binds a single-line live terminal id on a multi-line drawing to nothing (its end is loose; earth stays whole), and a core id on a single-line one too', () => {
        const single = design();
        expect(runElectricalChecks({ ...single, lineStyle: 'multiLine' }).results.filter((r) => r.check === 'looseConductorEnd')).toHaveLength(6);
        expect(runElectricalChecks({ ...asMultiLine(single), lineStyle: 'singleLine' }).results.filter((r) => r.check === 'looseConductorEnd').length).toBeGreaterThan(0);
    });
});

describe('the single-line reading', () => {
    it("judges a multi-line drawing's circuits with the single-line drawing's figures, whatever its values and its records' order", () => {
        fc.assert(
            fc.property(
                fc.integer({ min: 1, max: 20 }),
                fc.integer({ min: 1, max: 20 }),
                fc.integer({ min: 1, max: 300 }),
                fc.constantFrom<'AC1' | 'AC3'>('AC1', 'AC3'),
                fc.record({ mpptMinV: fc.integer({ min: 50, max: 400 }), maxInputCurrentA: fc.integer({ min: 5, max: 30 }) }),
                fc.integer(),
                (ns, ns2, lengthM, acSystem, inv, seed) => {
                    const single = design({ ns, ns2, lengthM, acSystem, inv });
                    const multi = asMultiLine(single);
                    const shuffled = { shapes: shuffle(multi.shapes, seed), bindings: shuffle(multi.bindings, seed + 1), lineStyle: multi.lineStyle };
                    const expected = runElectricalChecks(single, BASIS).results;
                    expect(runElectricalChecks(shuffled, BASIS).results.map(asSingle)).toEqual(expected);
                },
            ),
        );
    });

    it('reads every core as its terminal, and with one conductor a circuit keeps the first core by id', () => {
        const multi = asMultiLine(design());
        const graph = buildElectricalGraph(multi);
        const all = singleLineReading(graph, multi, { oneConductorPerCircuit: false });
        expect(all.lineStyle).toBe('singleLine');
        expect(all.shapes.filter((s) => s.type === CONDUCTOR_SHAPE_TYPE)).toHaveLength(multi.shapes.filter((s) => s.type === CONDUCTOR_SHAPE_TYPE).length);
        for (const b of all.bindings) {
            expect(b.type).toBe(TERMINAL_BINDING_TYPE);
            expect((b.props as { terminalId: string }).terminalId).not.toContain('.');
        }
        const one = singleLineReading(graph, multi, { oneConductorPerCircuit: true });
        expect(one.shapes.filter((s) => s.type === CONDUCTOR_SHAPE_TYPE).map((s) => s.id).sort()).toEqual(['shape:pe1', 'shape:w1~minus', 'shape:w2~minus', 'shape:w3~l', 'shape:w4~l', 'shape:w5~l', 'shape:w6~l']);
        expect(one.shapes.filter((s) => s.type === ELECTRICAL_SHAPE_TYPE)).toHaveLength(8);
        // The symbols are the drawing's: every core of the reading is a terminal the symbol has on a single-line drawing.
        const missing = one.bindings.filter((b) => {
            const symbol = multi.shapes.find((s) => s.id === b.toId)!;
            return !symbolTerminals(symbol.props as { symbol: string }).some((t) => t.id === (b.props as { terminalId: string }).terminalId);
        });
        expect(missing).toEqual([]);
    });
});
