/**
 * The documentation pack of an electrical design (Islestone module A34h;
 * Islestone's `tests/unit/electrical/pack-pdf.test.ts`, sub-phase 4.6g, same
 * licensor; its owner decisions 408 and 593): the pack reads the drawing's records
 * alone, the system data as sums of the values typed, partial when a symbol lacks
 * one, each section's devices by designation with their values, the protective
 * earth conductors and the underlays with the files their assets name; only an
 * underlay whose file is available with a checked preview copy is drawn, within the
 * limit, and every other one is named with why; what a PDF records of them, and
 * when that record makes it stale.
 */
import { canvasContentRecords } from '@/lib/pm/canvas/restore';
import type { CanvasRecord } from '@/lib/pm/canvas/schema';
import { electricalPackOf, packUnderlayRecord, packUnderlaysChanged, parsePackPdfSource, planPackUnderlays, type PackUnderlayFile } from '@/lib/pm/electrical/pack';

import { CONDUCTOR, DOCUMENT, ELECTRICAL_RECORDS, IMAGE, IMAGE_ASSET, INVERTER, MULTI_LINE_RECORDS, PAGE, PV_STRING, TERMINAL_END, TERMINAL_START } from '../../../fixtures/pm-canvas/records';
import { drawing, MODULE } from '../../../helpers/pm-electrical-drawing';

const PACK_RECORDS = [...ELECTRICAL_RECORDS, IMAGE_ASSET, IMAGE];

/** The fixture's records as the store path keeps them: each parsed by the canvas schema. */
function storedRecords(records: readonly unknown[]): CanvasRecord[] {
    const parsed = canvasContentRecords(JSON.stringify({ records }));
    if (!parsed) throw new Error('the fixture does not parse');
    return [...parsed.values()];
}
describe('electricalPackOf', () => {
    it('reads the fixture: system data, devices by section, the underlay counted', () => {
        const pack = electricalPackOf(storedRecords(PACK_RECORDS));
        expect(pack.system).toMatchObject({ pvModules: 12, pvModulesUncounted: 0, strings: 1, inverters: 1, inverterAcPowerKw: 5, inverterAcPowerPartial: false, batteries: 0, dcPeakPowerPartial: false });
        // No module rating on the drawing: no peak power, never a zero.
        expect(pack.system.dcPeakPowerWp).toBeUndefined();
        expect(pack.devices.conversion.map((d) => d.designation)).toEqual(['INV1', 'T1']);
        expect(pack.devices.protection.map((d) => d.designation)).toEqual(['Q1']);
        expect(pack.devices.earthing).toEqual([]);
        expect(pack.devices.conversion.find((d) => d.designation === 'T1')?.values).toEqual(
            expect.arrayContaining([
                { name: 'ratedPowerKva', value: 2500 },
                { name: 'vectorGroup', value: 'Dyn11' },
            ]),
        );
        expect(pack.underlays).toEqual([{ shapeId: 'shape:image1', attachmentId: 'att_1' }]);
        expect(pack.tables.titleBlock?.project).toBe('House roof');
    });

    it('sums peak power and AC power over what is stated, and says when a symbol is left out', () => {
        const d = drawing()
            .symbol('shape:s1', 'pv-string', { ...MODULE, designation: 'S1', modulesInSeries: 10, pmaxWp: 400 })
            .symbol('shape:a1', 'pv-array', { ...MODULE, designation: 'A1', modulesInSeries: 8, stringsInParallel: 2, pmaxWp: 400 })
            .symbol('shape:s2', 'pv-string', { ...MODULE, designation: 'S2', pmaxWp: 400 })
            .symbol('shape:i1', 'inverter', { designation: 'I1', ratedAcPowerKw: 5 })
            .symbol('shape:i2', 'inverter', { designation: 'I2' })
            .symbol('shape:e1', 'earth-electrode', { designation: 'E1', electrodeKind: 'rod', resistanceOhm: 12 })
            .symbol('shape:met', 'earthing-terminal', { designation: 'MET' })
            .wire('shape:pe1', ['shape:e1', 'pe'], ['shape:met', 'pe-1'], 'PE', { designation: 'PE1', crossSectionMm2: '16', material: 'Cu', lengthM: 4 })
            .build();
        const records = [
            ...d.shapes.map((s) => ({ typeName: 'shape', ...s })),
            ...d.bindings.map((b) => ({ typeName: 'binding', ...b })),
        ];
        const pack = electricalPackOf(records);
        // S1 10 + A1 16 counted; S2 has no count.
        expect(pack.system.pvModules).toBe(26);
        expect(pack.system.pvModulesUncounted).toBe(1);
        expect(pack.system.dcPeakPowerWp).toBe(26 * 400);
        expect(pack.system.dcPeakPowerPartial).toBe(true);
        expect(pack.system.inverterAcPowerKw).toBe(5);
        expect(pack.system.inverterAcPowerPartial).toBe(true);
        expect(pack.devices.earthing.map((x) => x.designation)).toEqual(['E1', 'MET']);
        expect(pack.earthingConductors.map((c) => c.designation)).toEqual(['PE1']);
    });

    it("reads a multi-line drawing as the single-line drawing it stands for: its strings at their inputs, each conductor as drawn", () => {
        const multi = electricalPackOf(storedRecords(MULTI_LINE_RECORDS));
        const single = electricalPackOf(storedRecords([DOCUMENT, PAGE, PV_STRING, INVERTER, CONDUCTOR, TERMINAL_START, TERMINAL_END]));
        expect(multi.system).toEqual(single.system);
        expect(multi.devices).toEqual(single.devices);
        const row = multi.tables.stringTable[0]!;
        expect(row.inputs).toEqual(single.tables.stringTable[0]!.inputs);
        // The + and − conductors are both the string's cables, and both are counted in the bill.
        expect(row.cables.map((c) => c.designation)).toEqual(['W1-', 'W1+']);
        const conductors = multi.tables.billOfMaterials.lines.flatMap((l) => (l.kind === 'conductor' ? [l] : []));
        expect(conductors.map((l) => [l.lengthM, l.conductorIds])).toEqual([[36, ['shape:wm', 'shape:wp']]]);
    });

    it('is the same whatever the records’ order', () => {
        const records = storedRecords(PACK_RECORDS);
        expect(electricalPackOf([...records].reverse())).toEqual(electricalPackOf(records));
    });
});

describe('underlays: which are drawn and what the PDF records (decision 593)', () => {
    const file = (over: Partial<PackUnderlayFile> = {}): PackUnderlayFile => ({ name: 'roof.png', sha256: 'a'.repeat(64), check: 'CLEAN', allowed: false, preview: true, ...over });
    const underlays = [
        { shapeId: 'shape:u1', attachmentId: 'att_a1' },
        { shapeId: 'shape:u2', attachmentId: 'att_a2' },
        { shapeId: 'shape:u3', attachmentId: 'att_a3' },
        { shapeId: 'shape:u4', attachmentId: 'att_a4' },
        { shapeId: 'shape:u5', attachmentId: 'att_a5' },
        { shapeId: 'shape:u6', attachmentId: 'att_a6' },
        { shapeId: 'shape:u7', attachmentId: null },
    ];
    const files = new Map<string, PackUnderlayFile>([
        ['att_a1', file()],
        ['att_a2', file({ check: 'PENDING', preview: false, sha256: null })],
        ['att_a3', file({ check: 'QUARANTINED', preview: false })],
        ['att_a4', file({ check: 'UNCHECKED', allowed: true, preview: false })],
        ['att_a5', file({ preview: false })],
        ['att_a6', file()],
    ]);

    it('draws only an available file with its checked preview copy, names every other with why, and holds the limit', () => {
        const lines = planPackUnderlays(underlays, files, { max: 1 });
        expect(lines.map((l) => l.state)).toEqual(['drawn', 'checking', 'held', 'withoutPreview', 'withoutPreview', 'overLimit', 'notThisCanvas']);
        expect(lines[0]).toMatchObject({ name: 'roof.png', sha256: 'a'.repeat(64) });
        expect(lines[6]).toMatchObject({ name: null, attachmentId: null });
        // With no limit (the print view), both drawable files are drawn.
        expect(planPackUnderlays(underlays, files).filter((l) => l.state === 'drawn').map((l) => l.shapeId)).toEqual(['shape:u1', 'shape:u6']);
    });

    it('records what it drew and what may yet be drawn, and is stale when either changes', () => {
        const lines = planPackUnderlays(underlays, files, { max: 1 });
        const record = packUnderlayRecord(lines, files);
        // An allowed file is downloaded only and never gets a preview copy: it is not waited for; nor is one past the limit.
        expect(record).toEqual({ drawn: ['att_a1'], waiting: ['att_a2', 'att_a3', 'att_a5'] });
        const source = { savedAt: null, ...record, items: ['wi_1'] };
        expect(parsePackPdfSource(JSON.parse(JSON.stringify(source)))).toEqual(source);
        // One from before the items were kept, and one whose list is no list, do not say what they name.
        expect([{ savedAt: null, ...record }, { ...source, items: 'wi_1' }].map((kept) => parsePackPdfSource(kept)?.items)).toEqual([null, null]);
        expect([parsePackPdfSource({ savedAt: null, drawn: [1], waiting: [] }), parsePackPdfSource(record)]).toEqual([null, null]);
        expect(packUnderlaysChanged(record, files)).toBe(false);
        // The file being checked becomes available with its preview copy.
        expect(packUnderlaysChanged(record, new Map([...files, ['att_a2', file()]]))).toBe(true);
        // The preview copy of an available file is made.
        expect(packUnderlaysChanged(record, new Map([...files, ['att_a5', file()]]))).toBe(true);
        // A drawn one is gone.
        const gone = new Map(files);
        gone.delete('att_a1');
        expect(packUnderlaysChanged(record, gone)).toBe(true);
    });

    it('a read that fails is not drawn and not waited for', () => {
        const lines = planPackUnderlays(underlays, files, { max: 1 }).map((l) => (l.state === 'drawn' ? { ...l, state: 'unreadable' as const } : l));
        expect(packUnderlayRecord(lines, files).drawn).toEqual([]);
        expect(packUnderlayRecord(lines, files).waiting).not.toContain('att_a1');
    });
});
