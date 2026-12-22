/**
 * The electrical checks over a drawing (Islestone module A34a; Islestone's
 * `tests/unit/electrical/checks/run.test.ts`, sub-phase 4.6c, same licensor;
 * `src/lib/pm/electrical/checks/run.ts`; owner decisions 404, 406 and 407): the
 * connectivity rules, each calculation's "Within limits", "Warning" and "Not
 * checked" (naming what is missing), the starter drawing's results, and a
 * warning exactly when a figure passes its limit.
 */
import fc from 'fast-check';

import { stringVocMax } from '@/lib/pm/electrical/checks/calculations';
import { IEC_60364_5_52, ELECTRICAL_CHECKS, ELECTRICAL_CHECK_IDS, type ElectricalCheckId } from '@/lib/pm/electrical/checks/catalogue';
import { runElectricalChecks, warnedShapes, type ElectricalChecksReport } from '@/lib/pm/electrical/checks/run';
import { solarStarter } from '@/lib/pm/electrical/starter';
import { BASIS, drawing, INVERTER, MODULE, type DrawingBuilder } from '../../../../helpers/pm-electrical-drawing';

const CABLE_DC = { lengthM: 20, crossSectionMm2: '4', material: 'Cu' };
const CABLE_AC = { lengthM: 2, crossSectionMm2: '6', material: 'Cu' };

/** Two strings on their own inputs of one inverter, its AC through a breaker and an RCD to a board and the grid. */
function filled(over: { pv?: Record<string, unknown>; inv?: Record<string, unknown>; rcd?: Record<string, unknown> | null } = {}): DrawingBuilder {
    const d = drawing()
        .symbol('shape:pv1', 'pv-string', { ...MODULE, modulesInSeries: 10, ...over.pv })
        .symbol('shape:pv2', 'pv-string', { ...MODULE, modulesInSeries: 10, ...over.pv })
        .symbol('shape:inv', 'inverter', { ...INVERTER, mpptInputs: 2, maxDcAcRatio: 1.7, ...over.inv })
        .symbol('shape:cb', 'breaker', { ratedCurrentA: 25 })
        .symbol('shape:db', 'distribution-board', { ways: 1, acSystem: 'AC1' })
        .symbol('shape:grid', 'grid-connection', { acSystem: 'AC1' })
        .wire('shape:w1', ['shape:pv1', 'dc'], ['shape:inv', 'mppt-1'], 'DC', CABLE_DC)
        .wire('shape:w2', ['shape:pv2', 'dc'], ['shape:inv', 'mppt-2'], 'DC', CABLE_DC)
        .wire('shape:w3', ['shape:inv', 'ac'], ['shape:cb', 'a'], 'AC1', CABLE_AC);
    if (over.rcd === null) {
        d.wire('shape:w5', ['shape:cb', 'b'], ['shape:db', 'in'], 'AC1', CABLE_AC);
    } else {
        d.symbol('shape:rcd', 'rcd', { rcdType: 'A', ...over.rcd })
            .wire('shape:w4', ['shape:cb', 'b'], ['shape:rcd', 'a'], 'AC1', CABLE_AC)
            .wire('shape:w5', ['shape:rcd', 'b'], ['shape:db', 'in'], 'AC1', CABLE_AC);
    }
    return d.wire('shape:w6', ['shape:db', 'way-1'], ['shape:grid', 'supply'], 'AC1', { ...CABLE_AC, lengthM: 10 });
}

const of = (report: ElectricalChecksReport, check: ElectricalCheckId) => report.results.filter((r) => r.check === check);
const only = (report: ElectricalChecksReport, check: ElectricalCheckId) => {
    const found = of(report, check);
    expect(found).toHaveLength(1);
    return found[0]!;
};

describe('runElectricalChecks', () => {
    it('finds the solar starter whole: no connectivity warning, every calculation not checked for want of values', () => {
        let n = 0;
        const starter = solarStarter({ x: 0, y: 0 }, (kind) => `${kind}:${String((n += 1)).padStart(3, '0')}`);
        const report = runElectricalChecks(starter);
        expect(report.counts.warning).toBe(0);
        expect(report.counts.withinLimits).toBe(0);
        expect(report.counts.notChecked).toBeGreaterThan(0);
        for (const r of report.results) {
            expect(ELECTRICAL_CHECKS[r.check].group).toBe('calculation');
            expect(r.missing.length + (r.reason ? 1 : 0)).toBeGreaterThan(0);
        }
        const moduleVoltage = report.results.find((r) => r.check === 'stringVoltageModule')!;
        expect(moduleVoltage.missing).toEqual(['maxSystemVoltageV', 'minDesignTempC', 'tempCoeffVocPctPerK', 'vocV']);
        expect(Object.values(report.names).map((x) => x.designation)).toEqual(expect.arrayContaining(['PV1', 'INV1', 'W1']));
    });

    it('finds a filled design within limits throughout, with its figures', () => {
        const report = runElectricalChecks(filled().build(), BASIS);
        expect(report.counts).toEqual({ warning: 0, notChecked: 0, withinLimits: report.results.length });
        const checks = new Set(report.results.map((r) => r.check));
        for (const id of ['stringVoltageInverter', 'stringVoltageModule', 'mpptWindow', 'mpptShortCircuitCurrent', 'mpptOperatingCurrent', 'dcAcRatio', 'stringFuses', 'voltageDrop', 'breakerInverter', 'rcdType'] as const) {
            expect(checks.has(id)).toBe(true);
        }
        const voc = of(report, 'stringVoltageInverter')[0]!;
        expect(voc.figures).toEqual([{ name: 'vocMax', value: 406.26, unit: 'V' }]);
        expect(voc.limits).toEqual([{ name: 'maxDcVoltageV', value: 600, unit: 'V' }]);
        expect(only(report, 'dcAcRatio').figures).toEqual([{ name: 'ratio', value: 1.6 }]);
        const drop = report.results.find((r) => r.check === 'voltageDrop' && r.subjects[0] === 'shape:w1')!;
        expect(drop.figures).toEqual([{ name: 'voltageDrop', value: 0.94, unit: 'pct' }]);
        expect(drop.subjects).toEqual(['shape:w1', 'shape:pv1']);
        expect(warnedShapes(report.results).size).toBe(0);
    });

    it('warns when a string is too long for the inverter, and names what a design without a basis lacks', () => {
        const long = runElectricalChecks(filled({ pv: { modulesInSeries: 15 } }).build(), BASIS);
        const voc = of(long, 'stringVoltageInverter');
        expect(voc.map((r) => r.status)).toEqual(['warning', 'warning']);
        expect(voc[0]!.figures[0]!.value).toBeCloseTo(609.39, 2);
        expect(warnedShapes(long.results)).toEqual(new Set(['shape:pv1', 'shape:pv2', 'shape:inv']));

        const noBasis = runElectricalChecks(filled().build());
        for (const r of of(noBasis, 'stringVoltageInverter')) {
            expect(r.status).toBe('notChecked');
            expect(r.missing).toEqual(['minDesignTempC']);
        }
        for (const r of of(noBasis, 'voltageDrop')) expect(r.missing).toEqual([r.subjects[0] === 'shape:w1' || r.subjects[0] === 'shape:w2' ? 'voltageDropLimitDcPct' : 'voltageDropLimitAcPct']);
    });

    it('warns when the MPPT window, the input currents and the DC/AC ratio are passed', () => {
        const hot = runElectricalChecks(filled({ inv: { mpptMinV: 300, maxShortCircuitCurrentA: 16, maxInputCurrentA: 12, maxDcAcRatio: 1.5 } }).build(), BASIS);
        expect(of(hot, 'mpptWindow').map((r) => r.status)).toEqual(['warning', 'warning']);
        expect(of(hot, 'mpptShortCircuitCurrent').map((r) => r.status)).toEqual(['warning', 'warning']);
        expect(of(hot, 'mpptOperatingCurrent').map((r) => r.status)).toEqual(['warning', 'warning']);
        expect(only(hot, 'dcAcRatio').status).toBe('warning');
        // A start voltage above the window's floor raises it.
        const start = runElectricalChecks(filled({ inv: { startVoltageV: 280 } }).build(), BASIS);
        expect(of(start, 'mpptWindow')[0]!.status).toBe('warning');
        // No ratio the manufacturer allows: not checked, the ratio still shown.
        const noLimit = runElectricalChecks(filled({ inv: { maxDcAcRatio: undefined } }).build(), BASIS);
        const ratio = only(noLimit, 'dcAcRatio');
        expect(ratio).toMatchObject({ status: 'notChecked', missing: ['maxDcAcRatio'], figures: [{ name: 'ratio', value: 1.6 }] });
    });

    it('judges the AC side: the breaker against the inverter, the RCD type it asks for', () => {
        const small = runElectricalChecks(filled({ inv: { maxAcCurrentA: 30 } }).build(), BASIS);
        expect(only(small, 'breakerInverter').status).toBe('warning');
        const noRcd = runElectricalChecks(filled({ rcd: null }).build(), BASIS);
        expect(only(noRcd, 'rcdType')).toMatchObject({ status: 'warning', reason: 'rcdNotDrawn', subjects: ['shape:inv'] });
        expect(only(runElectricalChecks(filled({ rcd: { rcdType: 'AC' } }).build(), BASIS), 'rcdType').status).toBe('warning');
        expect(only(runElectricalChecks(filled({ inv: { requiredRcdType: 'B' }, rcd: { rcdType: 'A' } }).build(), BASIS), 'rcdType').status).toBe('warning');
        expect(only(runElectricalChecks(filled({ inv: { requiredRcdType: 'B' }, rcd: { rcdType: 'B' } }).build(), BASIS), 'rcdType').status).toBe('withinLimits');
        expect(only(runElectricalChecks(filled({ inv: { requiredRcdType: 'none' }, rcd: null }).build(), BASIS), 'rcdType')).toMatchObject({ status: 'withinLimits', reason: 'noneRequired' });
        expect(only(runElectricalChecks(filled({ inv: { requiredRcdType: undefined } }).build(), BASIS), 'rcdType')).toMatchObject({ status: 'notChecked', missing: ['requiredRcdType'] });
        const noBreaker = runElectricalChecks(
            drawing().symbol('shape:inv', 'inverter', INVERTER).symbol('shape:grid', 'grid-connection', { acSystem: 'AC1' }).wire('shape:w', ['shape:inv', 'ac'], ['shape:grid', 'supply'], 'AC1').build(),
            BASIS,
        );
        expect(only(noBreaker, 'breakerInverter')).toMatchObject({ status: 'notChecked', missing: ['breaker'] });
    });

    it('needs string fuses past the reverse current a module takes, and judges the fuses drawn', () => {
        const strings = (fuse: Record<string, unknown> | null) => {
            const d = drawing().symbol('shape:inv', 'inverter', INVERTER).symbol('shape:cmb', 'combiner-box', { inputs: 3 });
            for (const i of [1, 2, 3]) {
                d.symbol(`shape:pv${i}`, 'pv-string', { ...MODULE, modulesInSeries: 10 });
                if (fuse) {
                    d.symbol(`shape:f${i}`, 'fuse', fuse)
                        .wire(`shape:a${i}`, [`shape:pv${i}`, 'dc'], [`shape:f${i}`, 'a'], 'DC')
                        .wire(`shape:b${i}`, [`shape:f${i}`, 'b'], ['shape:cmb', `in-${i}`], 'DC');
                } else {
                    d.wire(`shape:a${i}`, [`shape:pv${i}`, 'dc'], ['shape:cmb', `in-${i}`], 'DC');
                }
            }
            return runElectricalChecks(d.wire('shape:out', ['shape:cmb', 'out'], ['shape:inv', 'mppt-1'], 'DC').build(), BASIS);
        };
        const bare = only(strings(null), 'stringFuses');
        expect(bare).toMatchObject({ status: 'warning', reason: 'fusesNeeded', subjects: ['shape:inv', 'shape:pv1', 'shape:pv2', 'shape:pv3'] });
        expect(bare.figures).toEqual([{ name: 'reverseCurrent', value: 34, unit: 'A' }]);
        expect(only(strings({ ratedCurrentA: 20 }), 'stringFuses')).toMatchObject({ status: 'withinLimits', reason: 'fused' });
        expect(only(strings({ ratedCurrentA: 30 }), 'stringFuses')).toMatchObject({ status: 'warning', reason: 'fuseRating' });
        expect(only(strings({}), 'stringFuses')).toMatchObject({ status: 'notChecked', missing: ['ratedCurrentA'] });
        // Three strings on one input pass the input's short-circuit current: 1.25 × 3 × 13.6 = 51 A.
        expect(only(strings({ ratedCurrentA: 20 }), 'mpptShortCircuitCurrent').figures).toEqual([{ name: 'designCurrent', value: 51, unit: 'A' }]);
    });

    it("checks a DC surge protective device's continuous voltage against the strings it sees", () => {
        const spd = (ucpv: number) =>
            only(
                runElectricalChecks(
                    filled()
                        .symbol('shape:spd', 'spd', { maxContinuousVoltageV: ucpv })
                        .symbol('shape:pe', 'earth-electrode')
                        .wire('shape:s1', ['shape:spd', 'line'], ['shape:inv', 'mppt-1'], 'DC')
                        .wire('shape:s2', ['shape:spd', 'pe'], ['shape:pe', 'pe'], 'PE')
                        .build(),
                    BASIS,
                ),
                'spdVoltage',
            );
        expect(spd(1000)).toMatchObject({ status: 'withinLimits', subjects: ['shape:spd', 'shape:pv1'] });
        expect(spd(400).status).toBe('warning');
    });

    it('says why a voltage drop cannot be judged: a loose end, a load circuit, an optimiser', () => {
        const loose = runElectricalChecks(drawing().symbol('shape:pv', 'pv-string', MODULE).wire('shape:w', ['shape:pv', 'dc'], null, 'DC', CABLE_DC).build(), BASIS);
        expect(only(loose, 'voltageDrop')).toMatchObject({ status: 'notChecked', reason: 'looseEnd' });
        const offGrid = runElectricalChecks(
            drawing().symbol('shape:inv', 'inverter', INVERTER).symbol('shape:load', 'load', { acConnection: 'AC1' }).wire('shape:w', ['shape:inv', 'ac'], ['shape:load', 'ac'], 'AC1', CABLE_AC).build(),
            BASIS,
        );
        expect(only(offGrid, 'voltageDrop')).toMatchObject({ status: 'notChecked', reason: 'sourceNotDrawn' });
        const optimised = runElectricalChecks(
            drawing()
                .symbol('shape:pv', 'pv-module', MODULE)
                .symbol('shape:opt', 'optimiser')
                .symbol('shape:inv', 'inverter', INVERTER)
                .wire('shape:a', ['shape:pv', 'dc'], ['shape:opt', 'dc-in'], 'DC', CABLE_DC)
                .wire('shape:b', ['shape:opt', 'dc-out'], ['shape:inv', 'mppt-1'], 'DC', CABLE_DC)
                .build(),
            BASIS,
        );
        expect(of(optimised, 'voltageDrop').map((r) => r.reason)).toEqual(['optimiser', 'optimiser']);
        expect(only(optimised, 'stringVoltageInverter')).toMatchObject({ status: 'notChecked', reason: 'optimiser' });
        expect(ELECTRICAL_CHECKS.voltageDrop.basis).toEqual({ kind: 'standard', reference: IEC_60364_5_52 });
    });

    it('finds the connectivity faults', () => {
        const report = runElectricalChecks(
            drawing()
                .symbol('shape:alone', 'battery')
                .symbol('shape:cb', 'breaker')
                .symbol('shape:inv', 'inverter', { mpptInputs: 2, acConnection: 'AC1' })
                .symbol('shape:inv2', 'inverter', { acConnection: 'AC1' })
                .symbol('shape:pv1', 'pv-string', { ...MODULE, modulesInSeries: 10 })
                .symbol('shape:pv2', 'pv-string', { ...MODULE, modulesInSeries: 12, model: 'M410' })
                .symbol('shape:pv3', 'pv-string', { ...MODULE, modulesInSeries: 10 })
                .symbol('shape:pv4', 'pv-string', MODULE)
                .symbol('shape:pv5', 'pv-string', MODULE)
                // Two strings on one input, of different modules and lengths.
                .wire('shape:w1', ['shape:pv1', 'dc'], ['shape:inv', 'mppt-1'], 'DC')
                .wire('shape:w2', ['shape:pv2', 'dc'], ['shape:inv', 'mppt-1'], 'DC')
                // One string on two inputs.
                .wire('shape:w3', ['shape:pv3', 'dc'], ['shape:inv', 'mppt-2'], 'DC')
                .wire('shape:w4', ['shape:pv3', 'dc'], ['shape:inv2', 'mppt-1'], 'DC')
                // Two strings' outputs joined with no combiner box.
                .wire('shape:w5', ['shape:pv4', 'dc'], ['shape:pv5', 'dc'], 'DC')
                // A DC conductor on an AC terminal, and one end loose.
                .wire('shape:w6', ['shape:inv', 'ac'], ['shape:cb', 'a'], 'DC')
                .wire('shape:w7', ['shape:inv2', 'ac'], null, 'AC1')
                .build(),
        );
        const found = (check: ElectricalCheckId) => of(report, check).map((r) => ({ s: r.subjects, t: r.terminalId, r: r.reason }));
        expect(found('unconnectedSymbol')).toEqual([{ s: ['shape:alone'], t: undefined, r: undefined }]);
        expect(found('unconnectedTerminal')).toEqual([{ s: ['shape:cb'], t: 'b', r: undefined }]);
        expect(found('looseConductorEnd')).toEqual([{ s: ['shape:w7'], t: undefined, r: 'end' }]);
        expect(found('systemMismatch')).toEqual(
            expect.arrayContaining([
                { s: ['shape:w6', 'shape:inv'], t: 'ac', r: 'dcAc' },
                { s: ['shape:w6', 'shape:cb'], t: 'a', r: 'dcAc' },
            ]),
        );
        expect(found('outputsJoined')).toEqual([{ s: ['shape:pv4', 'shape:pv5'], t: undefined, r: undefined }]);
        expect(found('stringOnTwoInputs')).toEqual([{ s: ['shape:pv3', 'shape:inv', 'shape:inv2'], t: undefined, r: undefined }]);
        expect(found('mixedStringsOnInput')).toEqual([
            { s: ['shape:inv', 'shape:pv1', 'shape:pv2'], t: 'mppt-1', r: 'length' },
            { s: ['shape:inv', 'shape:pv1', 'shape:pv2'], t: 'mppt-1', r: 'model' },
        ]);
        // Warnings first, in the catalogue's order.
        const order = report.results.map((r) => [r.status, ELECTRICAL_CHECK_IDS.indexOf(r.check)] as const);
        const sorted = [...order].sort((a, b) => ['warning', 'notChecked', 'withinLimits'].indexOf(a[0]) - ['warning', 'notChecked', 'withinLimits'].indexOf(b[0]) || a[1] - b[1]);
        expect(order).toEqual(sorted);
    });

    it('lets a single-phase conductor take a three-phase terminal, never the reverse', () => {
        const run = (system: 'AC1' | 'AC3', terminal: 'AC1' | 'AC3') =>
            of(
                runElectricalChecks(
                    drawing()
                        .symbol('shape:a', 'breaker', { system: terminal })
                        .symbol('shape:b', 'breaker', { system: terminal })
                        .wire('shape:w', ['shape:a', 'b'], ['shape:b', 'a'], system)
                        .build(),
                ),
                'systemMismatch',
            );
        expect(run('AC1', 'AC3')).toEqual([]);
        expect(run('AC3', 'AC1').map((r) => r.reason)).toEqual(['threePhase', 'threePhase']);
    });

    it('warns on the string voltage exactly when Voc,max passes the limit, and names every value it lacks', () => {
        const fields = ['vocV', 'tempCoeffVocPctPerK', 'maxDcVoltageV', 'minDesignTempC'] as const;
        fc.assert(
            fc.property(
                fc.integer({ min: 1, max: 30 }),
                fc.integer({ min: -40, max: 20 }),
                fc.integer({ min: 100, max: 1500 }),
                fc.subarray([...fields]),
                (ns, tMin, limit, dropped) => {
                    const pv: Record<string, unknown> = { ...MODULE, modulesInSeries: ns };
                    const inv: Record<string, unknown> = { ...INVERTER, maxDcVoltageV: limit };
                    const basis: Record<string, number> = { ...BASIS, minDesignTempC: tMin };
                    for (const f of dropped) {
                        delete pv[f];
                        delete inv[f];
                        delete basis[f];
                    }
                    const d = drawing().symbol('shape:pv', 'pv-string', pv).symbol('shape:inv', 'inverter', inv).wire('shape:w', ['shape:pv', 'dc'], ['shape:inv', 'mppt-1'], 'DC').build();
                    const r = only(runElectricalChecks(d, basis), 'stringVoltageInverter');
                    if (dropped.length > 0) {
                        expect(r.status).toBe('notChecked');
                        expect(r.missing).toEqual([...dropped].sort());
                    } else {
                        expect(r.status).toBe(stringVocMax(ns, MODULE.vocV, MODULE.tempCoeffVocPctPerK, tMin) > limit ? 'warning' : 'withinLimits');
                    }
                },
            ),
        );
    });

    describe('utility scale (4.6f)', () => {
        /** Three strings through a combiner box onto one MPPT input. */
        const combined = (box: Record<string, unknown>, pv: Record<string, unknown> = {}) =>
            drawing()
                .symbol('shape:pv1', 'pv-string', { ...MODULE, modulesInSeries: 10, ...pv })
                .symbol('shape:pv2', 'pv-string', { ...MODULE, modulesInSeries: 10, ...pv })
                .symbol('shape:pv3', 'pv-string', { ...MODULE, modulesInSeries: 10, ...pv })
                .symbol('shape:cmb', 'combiner-box', { inputs: 3, ...box })
                .symbol('shape:inv', 'inverter', { ...INVERTER, maxShortCircuitCurrentA: 100, maxInputCurrentA: 100 })
                .wire('shape:w1', ['shape:pv1', 'dc'], ['shape:cmb', 'in-1'], 'DC')
                .wire('shape:w2', ['shape:pv2', 'dc'], ['shape:cmb', 'in-2'], 'DC')
                .wire('shape:w3', ['shape:pv3', 'dc'], ['shape:cmb', 'in-3'], 'DC')
                .wire('shape:w4', ['shape:cmb', 'out'], ['shape:inv', 'mppt-1'], 'DC');

        it("judges a combiner box's rated DC voltage against the highest Voc,max on its circuit and its rated current against 1.25 × Σ Np × Isc", () => {
            const ok = runElectricalChecks(combined({ ratedDcVoltageV: 1000, ratedCurrentA: 63 }).build(), BASIS);
            const voltage = only(ok, 'combinerVoltage');
            expect(voltage.status).toBe('withinLimits');
            expect(voltage.figures).toEqual([{ name: 'vocMax', value: 406.26, unit: 'V' }]);
            expect(voltage.limits).toEqual([{ name: 'ratedDcVoltageV', value: 1000, unit: 'V' }]);
            expect(voltage.subjects).toEqual(['shape:cmb', 'shape:pv1', 'shape:pv2', 'shape:pv3']);
            const current = only(ok, 'combinerCurrent');
            expect(current.status).toBe('withinLimits');
            expect(current.figures).toEqual([{ name: 'designCurrent', value: 51, unit: 'A' }]);
            expect(current.inputs).toEqual([{ name: 'strings', value: 3 }, { name: 'iscA', value: 13.6, unit: 'A' }]);
            expect(ELECTRICAL_CHECKS.combinerVoltage.basis).toEqual({ kind: 'standard', reference: 'IEC 62548-1:2023+AMD1:2025' });
            expect(ELECTRICAL_CHECKS.combinerCurrent.basis).toEqual({ kind: 'standard', reference: 'IEC 62548-1:2023+AMD1:2025' });

            const low = runElectricalChecks(combined({ ratedDcVoltageV: 400, ratedCurrentA: 50 }).build(), BASIS);
            expect(only(low, 'combinerVoltage').status).toBe('warning');
            expect(only(low, 'combinerCurrent').status).toBe('warning');
            expect(warnedShapes(low.results).has('shape:cmb')).toBe(true);
        });

        it('says a combiner box without its ratings, strings or design basis is not checked, naming what it lacks', () => {
            const bare = runElectricalChecks(combined({}).build());
            expect(only(bare, 'combinerVoltage')).toMatchObject({ status: 'notChecked', missing: ['minDesignTempC', 'ratedDcVoltageV'] });
            expect(only(bare, 'combinerCurrent')).toMatchObject({ status: 'notChecked', missing: ['ratedCurrentA'] });
            const empty = runElectricalChecks(
                drawing().symbol('shape:cmb', 'combiner-box', { ratedDcVoltageV: 1000, ratedCurrentA: 63 }).symbol('shape:inv', 'inverter', INVERTER).wire('shape:w', ['shape:cmb', 'out'], ['shape:inv', 'mppt-1'], 'DC').build(),
                BASIS,
            );
            expect(only(empty, 'combinerVoltage')).toMatchObject({ status: 'notChecked', missing: ['strings'] });
            expect(only(empty, 'combinerCurrent')).toMatchObject({ status: 'notChecked', missing: ['strings'] });
            // A box nothing is joined to has no result (its connectivity is reported instead).
            expect(of(runElectricalChecks(drawing().symbol('shape:cmb', 'combiner-box', { ratedDcVoltageV: 1000 }).build(), BASIS), 'combinerVoltage')).toEqual([]);
        });

        it("counts on a recombiner every string beneath it, and behind an optimiser checks neither rating", () => {
            const d = combined({ ratedDcVoltageV: 1000, ratedCurrentA: 63 })
                .symbol('shape:re', 'combiner-box', { inputs: 2, ratedDcVoltageV: 1000, ratedCurrentA: 200 })
                .symbol('shape:pv4', 'pv-string', { ...MODULE, modulesInSeries: 10 })
                .wire('shape:w5', ['shape:pv4', 'dc'], ['shape:re', 'in-2'], 'DC')
                .build();
            // Rewire: the first box's output into the recombiner, the recombiner onto the input.
            const shapes = d.shapes.filter((s) => s.id !== 'shape:w4');
            const bindings = d.bindings.filter((b) => b.fromId !== 'shape:w4');
            const rewired = drawing();
            rewired.shapes.push(...shapes);
            rewired.bindings.push(...bindings);
            rewired.wire('shape:w6', ['shape:cmb', 'out'], ['shape:re', 'in-1'], 'DC').wire('shape:w7', ['shape:re', 'out'], ['shape:inv', 'mppt-1'], 'DC');
            const report = runElectricalChecks(rewired.build(), BASIS);
            const reCurrent = of(report, 'combinerCurrent').find((r) => r.subjects[0] === 'shape:re')!;
            expect(reCurrent.figures).toEqual([{ name: 'designCurrent', value: 68, unit: 'A' }]);
            const boxCurrent = of(report, 'combinerCurrent').find((r) => r.subjects[0] === 'shape:cmb')!;
            expect(boxCurrent.figures).toEqual([{ name: 'designCurrent', value: 51, unit: 'A' }]);

            const optimised = drawing()
                .symbol('shape:pv1', 'pv-string', { ...MODULE, modulesInSeries: 10 })
                .symbol('shape:opt', 'optimiser')
                .symbol('shape:cmb', 'combiner-box', { inputs: 2, ratedDcVoltageV: 1000, ratedCurrentA: 63 })
                .wire('shape:w1', ['shape:pv1', 'dc'], ['shape:opt', 'dc-in'], 'DC')
                .wire('shape:w2', ['shape:opt', 'dc-out'], ['shape:cmb', 'in-1'], 'DC')
                .build();
            const opt = runElectricalChecks(optimised, BASIS);
            expect(only(opt, 'combinerVoltage')).toMatchObject({ status: 'notChecked', reason: 'optimiser' });
            expect(only(opt, 'combinerCurrent')).toMatchObject({ status: 'notChecked', reason: 'optimiser' });
        });

        it('warns on a combiner box exactly when Voc,max passes its rating', () => {
            fc.assert(
                fc.property(fc.integer({ min: 1, max: 40 }), fc.integer({ min: -40, max: 20 }), fc.integer({ min: 100, max: 1500 }), (ns, tMin, rating) => {
                    const report = runElectricalChecks(combined({ ratedDcVoltageV: rating, ratedCurrentA: 63 }, { modulesInSeries: ns }).build(), { ...BASIS, minDesignTempC: tMin });
                    expect(only(report, 'combinerVoltage').status).toBe(stringVocMax(ns, MODULE.vocV, MODULE.tempCoeffVocPctPerK, tMin) > rating ? 'warning' : 'withinLimits');
                }),
            );
        });

        it('joins an MV transformer to a ring main unit and MV switchgear with no warning, and calculates nothing on the MV side', () => {
            const report = runElectricalChecks(
                drawing()
                    .symbol('shape:tr', 'mv-transformer', { ratedPowerKva: 2500, lvWindingVoltageV: 800, mvWindingVoltageKv: 20 })
                    .symbol('shape:bus', 'busbar', { acSystem: 'AC3', taps: 1 })
                    .symbol('shape:rmu', 'ring-main-unit', { ringSwitches: 2, transformerFeeders: 1 })
                    .symbol('shape:sw', 'mv-switchgear', { incomingFeeders: 1, outgoingFeeders: 1 })
                    .symbol('shape:cb', 'mv-circuit-breaker')
                    .symbol('shape:ct', 'mv-current-transformer')
                    .symbol('shape:relay', 'protection-relay')
                    .symbol('shape:grid', 'mv-grid-connection', { networkVoltageKv: 20 })
                    .wire('shape:w1', ['shape:bus', 'tap-1'], ['shape:tr', 'lv'], 'AC3')
                    .wire('shape:w2', ['shape:tr', 'mv'], ['shape:rmu', 'feeder-1'], 'MV', { lengthM: 10, crossSectionMm2: '95', material: 'Al' })
                    .wire('shape:w3', ['shape:rmu', 'ring-1'], ['shape:sw', 'out-1'], 'MV')
                    .wire('shape:w4', ['shape:sw', 'in-1'], ['shape:ct', 'b'], 'MV')
                    .wire('shape:w5', ['shape:ct', 'a'], ['shape:cb', 'b'], 'MV')
                    .wire('shape:w6', ['shape:cb', 'a'], ['shape:grid', 'supply'], 'MV')
                    .wire('shape:w7', ['shape:ct', 'data'], ['shape:relay', 'measuring'], 'DATA')
                    .wire('shape:w8', ['shape:relay', 'trip'], ['shape:cb', 'trip'], 'DATA')
                    .build(),
                BASIS,
            );
            const connectivity = report.results.filter((r) => ELECTRICAL_CHECKS[r.check].group === 'connectivity');
            expect(connectivity.filter((r) => !r.subjects.includes('shape:bus'))).toEqual([]);
            const drops = of(report, 'voltageDrop').filter((r) => r.subjects[0] !== 'shape:w1');
            expect(drops.map((r) => [r.subjects[0], r.status, r.reason])).toEqual(
                ['shape:w2', 'shape:w3', 'shape:w4', 'shape:w5', 'shape:w6'].map((id) => [id, 'notChecked', 'mediumVoltage']),
            );
            expect(report.counts.warning).toBe(connectivity.filter((r) => r.status === 'warning').length);
        });

        it('warns when a medium-voltage conductor meets a low-voltage terminal, or a low-voltage one an MV terminal', () => {
            const run = (system: 'AC3' | 'MV', a: [string, string], b: [string, string]) =>
                of(
                    runElectricalChecks(
                        drawing().symbol('shape:tr', 'mv-transformer').symbol('shape:rmu', 'ring-main-unit').symbol('shape:db', 'distribution-board', { acSystem: 'AC3' }).wire('shape:w', a, b, system).build(),
                    ),
                    'systemMismatch',
                );
            expect(run('MV', ['shape:tr', 'mv'], ['shape:rmu', 'feeder-1'])).toEqual([]);
            expect(run('MV', ['shape:tr', 'lv'], ['shape:rmu', 'feeder-1']).map((r) => [r.terminalId, r.reason])).toEqual([['lv', 'voltageLevel']]);
            expect(run('AC3', ['shape:db', 'way-1'], ['shape:rmu', 'ring-1']).map((r) => [r.terminalId, r.reason])).toEqual([['ring-1', 'voltageLevel']]);
            expect(run('MV', ['shape:tr', 'mv'], ['shape:tr', 'pe']).map((r) => r.reason)).toEqual(['earth']);
        });

        it('reports a relay joined to nothing as not connected, and warns of each of its measuring and trip terminals left free (decision 585)', () => {
            const alone = runElectricalChecks(drawing().symbol('shape:relay', 'protection-relay').build());
            expect(of(alone, 'unconnectedSymbol').map((r) => r.subjects)).toEqual([['shape:relay']]);
            expect(of(alone, 'unconnectedTerminal')).toEqual([]);
            // Wired to its current transformer and its breaker, the relay is warned of nothing.
            const wired = runElectricalChecks(
                drawing()
                    .symbol('shape:relay', 'protection-relay')
                    .symbol('shape:ct', 'mv-current-transformer')
                    .symbol('shape:cb', 'mv-circuit-breaker')
                    .wire('shape:w1', ['shape:ct', 'data'], ['shape:relay', 'measuring'], 'DATA')
                    .wire('shape:w2', ['shape:relay', 'trip'], ['shape:cb', 'trip'], 'DATA')
                    .build(),
            );
            expect(wired.results.filter((r) => r.status === 'warning' && r.subjects[0] === 'shape:relay')).toEqual([]);
            // Every way of wiring some of its three terminals: a warning for exactly the required ones left free.
            const ports = ['measuring', 'trip', 'comms'] as const;
            const peer = { measuring: ['shape:ct', 'data'], trip: ['shape:cb', 'trip'], comms: ['shape:mon', 'data-1'] } as const;
            fc.assert(
                fc.property(fc.subarray([...ports], { minLength: 1 }), (attached) => {
                    let d = drawing()
                        .symbol('shape:relay', 'protection-relay')
                        .symbol('shape:ct', 'mv-current-transformer')
                        .symbol('shape:cb', 'mv-circuit-breaker')
                        .symbol('shape:mon', 'monitoring-device');
                    for (const port of attached) d = d.wire(`shape:w-${port}`, ['shape:relay', port], [...peer[port]] as [string, string], 'DATA');
                    const report = runElectricalChecks(d.build());
                    const free = of(report, 'unconnectedTerminal')
                        .filter((r) => r.subjects[0] === 'shape:relay')
                        .map((r) => r.terminalId)
                        .sort();
                    expect(free).toEqual(['measuring', 'trip'].filter((port) => !attached.includes(port as (typeof ports)[number])));
                    expect(of(report, 'unconnectedSymbol').filter((r) => r.subjects[0] === 'shape:relay')).toEqual([]);
                }),
            );
        });

        it("lets two transformers meet on a ring main unit's busbar", () => {
            const two = (junction: boolean) =>
                of(
                    runElectricalChecks(
                        (junction
                            ? drawing().symbol('shape:rmu', 'ring-main-unit').wire('shape:w0', ['shape:tr1', 'mv'], ['shape:rmu', 'feeder-1'], 'MV')
                            : drawing().wire('shape:w0', ['shape:tr1', 'mv'], ['shape:tr2', 'mv'], 'MV')
                        )
                            .symbol('shape:tr1', 'mv-transformer')
                            .symbol('shape:tr2', 'mv-transformer')
                            .wire('shape:w9', ['shape:tr2', 'mv'], junction ? ['shape:rmu', 'feeder-1'] : ['shape:tr1', 'mv'], 'MV')
                            .build(),
                    ),
                    'outputsJoined',
                );
            expect(two(false).map((r) => r.subjects)).toEqual([['shape:tr1', 'shape:tr2']]);
            expect(two(true)).toEqual([]);
        });
    });

    it('names every check it reports in the catalogue, each with a basis', () => {
        const kinds = ['drawing', 'manufacturer', 'standard'];
        expect(ELECTRICAL_CHECK_IDS.filter((id) => !kinds.includes(ELECTRICAL_CHECKS[id].basis.kind))).toEqual([]);
        expect(ELECTRICAL_CHECK_IDS.filter((id) => (ELECTRICAL_CHECKS[id].group === 'connectivity') !== (ELECTRICAL_CHECKS[id].basis.kind === 'drawing'))).toEqual([]);
    });
});
