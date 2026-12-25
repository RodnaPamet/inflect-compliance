/**
 * The string table, the bill of materials and the title block (Islestone module
 * A34a; Islestone's `tests/unit/electrical/tables.test.ts`, sub-phase 4.6d, same
 * licensor; `src/lib/pm/electrical/tables.ts`; owner decision 408): read from
 * the same graph and calculations as the checks, in a stable order whatever the
 * records' order, counted by product or by rating, PV modules as modules,
 * conductors by system, type and size with the margin rounded up, and the CSV
 * neutralised against formula injection.
 */
import fc from 'fast-check';

import { toCsv } from '@/lib/csv/format-csv';
import { stringVocMax, voltageAt } from '@/lib/pm/electrical/checks/calculations';
import { buildElectricalGraph } from '@/lib/pm/electrical/checks/graph';
import { runElectricalChecks } from '@/lib/pm/electrical/checks/run';
import { solarStarter } from '@/lib/pm/electrical/starter';
import {
    DESIGN_BASIS_META_KEY,
    TITLE_BLOCK_SHAPE_TYPE,
} from '@/lib/pm/electrical/spec';
import { ARRAY_LAYOUT_SHAPE_TYPE } from '@/lib/pm/electrical/array-layout-spec';
import { layoutPlacements } from '@/lib/pm/electrical/layout';
import {
    BILL_OF_MATERIALS_LINE_KEY_PATTERN,
    billOfMaterialsExport,
    billOfMaterialsOf,
    electricalTableLines,
    electricalTablesOf,
    stringTableExport,
    stringTableOf,
    titleBlockOf,
    type BillOfMaterialsLine,
    type BillOfMaterialsWords,
    type StringTableWords,
} from '@/lib/pm/electrical/tables';
import { BASIS, drawing, INVERTER, MODULE } from '../../../helpers/pm-electrical-drawing';

const CABLE_DC = { lengthM: 20, crossSectionMm2: '4', material: 'Cu', cableType: 'H1Z2Z2-K', cores: 1 };
const CABLE_AC = { lengthM: 2.4, crossSectionMm2: '6', material: 'Cu', cableType: 'NYY-J', cores: 3 };

/** Two strings (S10 fused, S2 not) and an array on one inverter, the inverter to the grid through a breaker. */
function design() {
    return drawing()
        .symbol('shape:s10', 'pv-string', { ...MODULE, designation: 'S10', modulesInSeries: 10, azimuthDeg: 180, tiltDeg: 30 })
        .symbol('shape:s2', 'pv-string', { ...MODULE, designation: 'S2', modulesInSeries: 12 })
        .symbol('shape:arr', 'pv-array', { ...MODULE, designation: 'A1', modulesInSeries: 8, stringsInParallel: 2 })
        .symbol('shape:f1', 'fuse', { designation: 'F1', ratedCurrentA: 20 })
        .symbol('shape:inv', 'inverter', { ...INVERTER, designation: 'INV1', manufacturer: 'Sun', model: 'X5', mpptInputs: 3 })
        .symbol('shape:cb', 'breaker', { designation: 'Q1', ratedCurrentA: 25 })
        .symbol('shape:cb2', 'breaker', { designation: 'Q2', ratedCurrentA: 25 })
        .symbol('shape:grid', 'grid-connection', { acSystem: 'AC1' })
        .wire('shape:w1', ['shape:s10', 'dc'], ['shape:f1', 'a'], 'DC', { ...CABLE_DC, designation: 'W1' })
        .wire('shape:w2', ['shape:f1', 'b'], ['shape:inv', 'mppt-1'], 'DC', { ...CABLE_DC, designation: 'W2', lengthM: 5.5 })
        .wire('shape:w3', ['shape:s2', 'dc'], ['shape:inv', 'mppt-2'], 'DC', { ...CABLE_DC, designation: 'W3' })
        .wire('shape:w4', ['shape:arr', 'dc'], ['shape:inv', 'mppt-3'], 'DC', { ...CABLE_DC, designation: 'W4', lengthM: undefined })
        .wire('shape:w5', ['shape:inv', 'ac'], ['shape:cb', 'a'], 'AC1', { ...CABLE_AC, designation: 'W5' })
        .wire('shape:w6', ['shape:cb', 'b'], ['shape:grid', 'supply'], 'AC1', { ...CABLE_AC, designation: 'W6' });
}

const STRING_WORDS: StringTableWords = {
    header: {
        designation: 'Designation',
        inputs: 'Input',
        module: 'Module',
        modulesInSeries: 'Ns',
        stringsInParallel: 'Np',
        azimuthDeg: 'Azimuth',
        tiltDeg: 'Tilt',
        layouts: 'Layouts',
        placedModules: 'Placed',
        vocMaxV: 'Voc max',
        vmpHotV: 'Vmp hot',
        vmpColdV: 'Vmp cold',
        iscA: 'Isc',
        fuses: 'Fuses',
        cables: 'Cables',
        measuredVocV: 'Voc measured',
        measuredIscA: 'Isc measured',
        insulationResistanceMohm: 'Insulation',
    },
    input: (i) => `${i.designation} ${i.terminalId}`,
    fuse: (f) => f.designation,
    cable: (c) => c.designation,
    module: (r) => [r.manufacturer, r.model].filter(Boolean).join(' '),
    layout: (l) => `${l.designation} ${l.modules}`,
};
const BILL_WORDS: BillOfMaterialsWords = {
    header: { item: 'Item', description: 'Description', quantity: 'Quantity', unit: 'Unit', drawnLengthM: 'Drawn', note: 'Note' },
    item: (l) => (l.kind === 'conductor' ? 'Cable' : l.symbol),
    description: (l) => (l.kind === 'conductor' ? `${l.cableType ?? ''}` : [l.manufacturer, l.model].filter(Boolean).join(' ')),
    unit: (l) => (l.kind === 'conductor' ? 'm' : 'pcs'),
    note: () => '',
};

describe('stringTableOf', () => {
    it('reads each string with its input, module, figures, fuses and cables, as the checks read them', () => {
        const d = design().build();
        const rows = stringTableOf(buildElectricalGraph(d), BASIS);
        expect(rows.map((r) => r.designation)).toEqual(['A1', 'S2', 'S10']);
        const s10 = rows.find((r) => r.id === 'shape:s10')!;
        expect(s10.inputs).toEqual([{ id: 'shape:inv', designation: 'INV1', symbol: 'inverter', terminalId: 'mppt-1' }]);
        expect(s10).toMatchObject({ manufacturer: 'Acme', model: 'M400', modulesInSeries: 10, stringsInParallel: 1, azimuthDeg: 180, tiltDeg: 30, iscA: 13.6 });
        expect(s10.vocMaxV).toBe(Math.round(stringVocMax(10, MODULE.vocV, MODULE.tempCoeffVocPctPerK, BASIS.minDesignTempC) * 100) / 100);
        expect(s10.vmpHotV).toBe(Math.round(voltageAt(10, MODULE.vmpV, MODULE.tempCoeffVocPctPerK, BASIS.maxCellTempC) * 100) / 100);
        expect(s10.vmpColdV).toBe(Math.round(voltageAt(10, MODULE.vmpV, MODULE.tempCoeffVocPctPerK, BASIS.minDesignTempC) * 100) / 100);
        expect(s10.fuses).toEqual([{ id: 'shape:f1', designation: 'F1', ratedCurrentA: 20 }]);
        expect(s10.cables.map((c) => c.designation)).toEqual(['W1']);
        const s2 = rows.find((r) => r.id === 'shape:s2')!;
        expect(s2.inputs.map((i) => i.terminalId)).toEqual(['mppt-2']);
        expect(s2.fuses).toEqual([]);
        expect(rows.find((r) => r.id === 'shape:arr')).toMatchObject({ modulesInSeries: 8, stringsInParallel: 2 });
    });

    it('reports the same Voc,max as the checks for every string', () => {
        const d = design().build();
        const report = runElectricalChecks(d, BASIS);
        const rows = stringTableOf(buildElectricalGraph(d), BASIS);
        for (const r of report.results.filter((x) => x.check === 'stringVoltageModule')) {
            const row = rows.find((x) => x.id === r.subjects[0])!;
            expect(r.figures[0]!.value).toBe(row.vocMaxV);
        }
    });

    it('leaves a figure empty when the drawing lacks its inputs', () => {
        const rows = stringTableOf(buildElectricalGraph(design().build()), {});
        expect(rows.every((r) => r.vocMaxV === undefined && r.vmpHotV === undefined && r.vmpColdV === undefined)).toBe(true);
        const bare = stringTableOf(buildElectricalGraph(drawing().symbol('shape:s', 'pv-string', {}).build()), BASIS);
        expect(bare).toEqual([{ id: 'shape:s', designation: 'S', symbol: 'pv-string', inputs: [], stringsInParallel: 1, fuses: [], cables: [], layouts: [] }]);
    });

    it('keeps the starter drawing readable', () => {
        let n = 0;
        const starter = solarStarter({ x: 0, y: 0 }, (kind) => `${kind}:${String((n += 1)).padStart(3, '0')}`);
        const rows = stringTableOf(buildElectricalGraph(starter), {});
        expect(rows.length).toBeGreaterThan(0);
        expect(rows[0]!.inputs.length).toBeGreaterThan(0);
    });
});

describe('billOfMaterialsOf', () => {
    const bill = () => billOfMaterialsOf(buildElectricalGraph(design().build()), { conductorMarginPct: 10 });

    it('counts PV modules as modules, other equipment by symbol, and leaves out what the installer does not supply', () => {
        const { lines } = bill();
        const pv = lines.filter((l): l is Extract<BillOfMaterialsLine, { kind: 'equipment' }> => l.kind === 'equipment' && l.symbol === 'pv-module');
        expect(pv).toHaveLength(1);
        expect(pv[0]).toMatchObject({ manufacturer: 'Acme', model: 'M400', quantity: 10 + 12 + 16, uncounted: 0 });
        expect(pv[0]!.symbolIds).toEqual(['shape:arr', 'shape:s10', 'shape:s2']);
        const breakers = lines.filter((l) => l.kind === 'equipment' && l.symbol === 'breaker');
        expect(breakers).toHaveLength(1);
        expect(breakers[0]).toMatchObject({ quantity: 2, ratings: [{ name: 'ratedCurrentA', value: 25 }] });
        expect(lines.some((l) => l.kind === 'equipment' && l.symbol === 'grid-connection')).toBe(false);
    });

    it('adds conductor lengths by system and size, with the margin rounded up to whole metres', () => {
        const { lines, conductorMarginPct } = bill();
        expect(conductorMarginPct).toBe(10);
        const dc = lines.find((l) => l.kind === 'conductor' && l.system === 'DC')!;
        expect(dc).toMatchObject({ lengthM: 45.5, orderLengthM: 51, unmeasured: 1, cableType: 'H1Z2Z2-K', crossSectionMm2: '4' });
        const ac = lines.find((l) => l.kind === 'conductor' && l.system === 'AC1')!;
        expect(ac).toMatchObject({ lengthM: 4.8, orderLengthM: 6, unmeasured: 0 });
        const none = billOfMaterialsOf(buildElectricalGraph(design().build()), {});
        expect(none.lines.find((l) => l.kind === 'conductor' && l.system === 'AC1')).toMatchObject({ orderLengthM: 5 });
    });

    it('gives every line a distinct key the route takes', () => {
        const { lines } = bill();
        const keys = lines.map((l) => l.key);
        expect(new Set(keys).size).toBe(keys.length);
        expect(keys.filter((k) => !BILL_OF_MATERIALS_LINE_KEY_PATTERN.test(k))).toEqual([]);
    });

    it("counts a battery as its bank's modules, one where the drawing says none", () => {
        const b = billOfMaterialsOf(
            buildElectricalGraph(
                drawing()
                    .symbol('shape:b1', 'battery', { manufacturer: 'Cell', model: 'B5', modulesInSeries: 4, modulesInParallel: 2 })
                    .symbol('shape:b2', 'battery', { manufacturer: 'Cell', model: 'B5' })
                    .build(),
            ),
            {},
        );
        expect(b.lines).toEqual([expect.objectContaining({ symbol: 'battery', manufacturer: 'Cell', model: 'B5', quantity: 9, symbolIds: ['shape:b1', 'shape:b2'] })]);
    });

    it('counts a PV symbol without its module count apart, not as zero', () => {
        const b = billOfMaterialsOf(buildElectricalGraph(drawing().symbol('shape:s', 'pv-string', { ...MODULE }).build()), {});
        expect(b.lines[0]).toMatchObject({ symbol: 'pv-module', quantity: 0, uncounted: 1 });
    });

    it('gives the same tables whatever the records order', () => {
        const d = design().build();
        const base = { s: stringTableOf(buildElectricalGraph(d), BASIS), b: billOfMaterialsOf(buildElectricalGraph(d), { conductorMarginPct: 5 }) };
        fc.assert(
            fc.property(fc.shuffledSubarray([...d.shapes], { minLength: d.shapes.length }), fc.shuffledSubarray([...d.bindings], { minLength: d.bindings.length }), (shapes, bindings) => {
                const g = buildElectricalGraph({ shapes, bindings });
                expect(stringTableOf(g, BASIS)).toEqual(base.s);
                expect(billOfMaterialsOf(g, { conductorMarginPct: 5 })).toEqual(base.b);
            }),
        );
    });

    it('reads which modules the array layouts place in each string (4.6e, decision 414)', () => {
        const d = design().build();
        const layout = (id: string, designation: string, strings: string[], cells: number[]) => ({
            typeName: 'shape',
            id,
            type: ARRAY_LAYOUT_SHAPE_TYPE,
            props: { designation, rows: 1, columns: cells.length, orientation: 'portrait', strings, cells, w: 100, h: 64 },
        });
        const records = [
            ...d.shapes.map((s) => ({ typeName: 'shape', ...s })),
            ...d.bindings.map((b) => ({ typeName: 'binding', ...b })),
            layout('shape:lb', 'Roof B', ['shape:s10'], [1, 1, 0]),
            layout('shape:la', 'Roof A', ['shape:s10', 'shape:arr', 'shape:gone'], [1, 2, 2, 3]),
            // A layout the schema refuses (its cells do not fill its grid) places nothing.
            { ...layout('shape:lx', 'Broken', ['shape:s2'], [1]), props: { ...layout('shape:lx', 'Broken', ['shape:s2'], [1]).props, columns: 3 } },
        ];
        const t = electricalTablesOf(records);
        const byName = Object.fromEntries(t.stringTable.map((r) => [r.designation, r]));
        expect(byName.S10).toMatchObject({ placedModules: 3, layouts: [{ id: 'shape:la', designation: 'Roof A', modules: 1 }, { id: 'shape:lb', designation: 'Roof B', modules: 2 }] });
        expect(byName.A1).toMatchObject({ placedModules: 2, layouts: [{ id: 'shape:la', designation: 'Roof A', modules: 2 }] });
        expect(byName.S2!.placedModules).toBeUndefined();
        expect(byName.S2!.layouts).toEqual([]);
        // A string no symbol has is counted by the placements and shown in no row.
        expect(layoutPlacements(records.map((r) => ({ id: r.id as string, type: (r as { type: string }).type, props: (r as { props: unknown }).props }))).get('shape:gone')).toMatchObject({ modules: 1 });
        // The layouts change no other figure.
        const without = electricalTablesOf(records.filter((r) => r.type !== ARRAY_LAYOUT_SHAPE_TYPE));
        expect(t.stringTable.map(({ layouts: _l, placedModules: _p, ...rest }) => rest)).toEqual(without.stringTable.map(({ layouts: _l, placedModules: _p, ...rest }) => rest));
        expect(t.billOfMaterials).toEqual(without.billOfMaterials);
        const csv = toCsv(electricalTableLines(stringTableExport(t.stringTable, STRING_WORDS)));
        expect(csv).toContain('"Roof A 1; Roof B 2","3",');
    });
});

describe('titleBlockOf and electricalTablesOf', () => {
    it('reads the first title block by id, a bad date as none', () => {
        const shapes = [
            { id: 'shape:tb2', type: TITLE_BLOCK_SHAPE_TYPE, props: { project: 'Second', site: '', designer: '', revision: '', date: '' } },
            { id: 'shape:tb1', type: TITLE_BLOCK_SHAPE_TYPE, props: { project: 'House', site: 'Sofia', designer: 'Ana', revision: 'B', date: '2026-02-30' } },
        ];
        expect(titleBlockOf(shapes)).toEqual({ project: 'House', site: 'Sofia', designer: 'Ana', revision: 'B', date: '' });
        expect(titleBlockOf([])).toBeNull();
    });

    it('reads tables from canvas records with the design basis and margin from the document', () => {
        const d = design().build();
        const records = [
            { typeName: 'document', id: 'document:document', meta: { [DESIGN_BASIS_META_KEY]: BASIS, billOfMaterials: { conductorMarginPct: 10 } } },
            ...d.shapes.map((s) => ({ typeName: 'shape', ...s })),
            ...d.bindings.map((b) => ({ typeName: 'binding', ...b })),
            { typeName: 'shape', id: 'shape:tb', type: TITLE_BLOCK_SHAPE_TYPE, props: { project: 'House', site: '', designer: '', revision: 'A', date: '2026-01-02' } },
        ];
        const t = electricalTablesOf(records);
        expect(t.stringTable).toEqual(stringTableOf(buildElectricalGraph(d), BASIS));
        expect(t.billOfMaterials).toEqual(billOfMaterialsOf(buildElectricalGraph(d), { conductorMarginPct: 10 }));
        expect(t.titleBlock).toMatchObject({ project: 'House', revision: 'A', date: '2026-01-02' });
    });
});

describe('the CSV', () => {
    it('neutralises a formula in any text cell and leaves the commissioning columns empty', () => {
        const d = design().symbol('shape:evil', 'pv-string', { ...MODULE, designation: '=HYPERLINK("x")', manufacturer: '+cmd', modulesInSeries: 2 }).build();
        const rows = stringTableOf(buildElectricalGraph(d), BASIS);
        const csv = toCsv(electricalTableLines(stringTableExport(rows, STRING_WORDS)));
        expect(csv).toContain(`'=HYPERLINK`);
        expect(csv).toContain(`'+cmd`);
        expect(csv).not.toContain('"=HYPERLINK');
        const table = stringTableExport(rows, STRING_WORDS);
        expect(table.header).toEqual(['Designation', 'Input', 'Module', 'Ns', 'Np', 'Azimuth', 'Tilt', 'Layouts', 'Placed', 'Voc max', 'Vmp hot', 'Vmp cold', 'Isc', 'Fuses', 'Cables', 'Voc measured', 'Isc measured', 'Insulation']);
        expect(table.rows).toHaveLength(rows.length);
        expect(electricalTableLines(table).slice(1).filter((line) => line.slice(-3).join('') !== '')).toEqual([]);
        const bill = billOfMaterialsOf(buildElectricalGraph(d), { conductorMarginPct: 10 });
        const billCsv = toCsv(electricalTableLines(billOfMaterialsExport(bill, BILL_WORDS)));
        expect(billCsv).toContain(`'+cmd`);
        expect(billCsv.split('\n')[0]).toBe('"Item","Description","Quantity","Unit","Drawn","Note"');
    });
});
