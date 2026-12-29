/**
 * The equipment library's pure rules (Islestone module A34a; Islestone's
 * `tests/unit/electrical/equipment.test.ts`, sub-phase 4.6b, same licensor; its
 * owner decision 413; `src/lib/pm/electrical/equipment.ts`): every kind and
 * every symbol it is picked onto come from the spec, an entry holds its kind's
 * fields less the per-design ones, picking copies exactly the symbol's library
 * fields (never a per-design one, never two products' values mixed), the values
 * are held to the spec's bounds, and the CSV is read line by line with every
 * refusal named. An entry's remark (decision 567) is never copied onto a
 * drawing, and names are compared without regard to case (decision 568). An
 * array layout takes a PV module's names and size (decision 579, #6913).
 */
import fc from 'fast-check';

import {
    EQUIPMENT_IMPORT_MAX_ROWS,
    equipmentChange,
    equipmentCsvHeader,
    equipmentDifferences,
    equipmentFields,
    equipmentNameKey,
    EQUIPMENT_REMARK_MAX,
    EquipmentInputSchema,
    equipmentValuesSchema,
    libraryFieldsOf,
    optionKey,
    parseEquipmentCsv,
    parseFieldValue,
} from '@/lib/pm/electrical/equipment';
import { ARRAY_LAYOUT_EQUIPMENT_KINDS, ARRAY_LAYOUT_LIBRARY_FIELDS } from '@/lib/pm/electrical/array-layout-spec';
import { changeArrayLayout, defaultArrayLayoutProps } from '@/lib/pm/electrical/layout';
import {
    ELECTRICAL_FIELDS,
    ELECTRICAL_SYMBOL_IDS,
    electricalPropsSchema,
    equipmentKindsFor,
    EQUIPMENT_KIND_IDS,
    EQUIPMENT_KINDS,
    symbolFields,
    type ElectricalFieldSpec,
    type EquipmentKind,
} from '@/lib/pm/electrical/spec';

const ENTRY = {
    id: 'eq1',
    manufacturer: 'Example Solar',
    model: 'ES-440',
    values: { pmaxWp: 440, vocV: 49.5, iscA: 11.2, tempCoeffVocPctPerK: -0.27, moduleWidthMm: 1134 },
};

describe('the kinds', () => {
    it('are the symbols that carry a manufacturer and a model, each picked onto symbols that carry them too', () => {
        const withNames = ELECTRICAL_SYMBOL_IDS.filter((s) => {
            const names = symbolFields(s).map((f) => f.name);
            return names.includes('manufacturer') && names.includes('model');
        });
        const targets = EQUIPMENT_KIND_IDS.flatMap((k) => [...EQUIPMENT_KINDS[k]]);
        // Every symbol with a manufacturer and a model takes an entry of some kind, and only those.
        expect([...new Set(targets)].sort()).toEqual([...withNames].sort());
        // A kind is a symbol, picked onto itself first.
        for (const kind of EQUIPMENT_KIND_IDS) expect(EQUIPMENT_KINDS[kind][0]).toBe(kind);
    });

    it("gives every symbol it is picked onto nothing the kind's entry cannot fill", () => {
        for (const kind of EQUIPMENT_KIND_IDS) {
            const held = new Set(['manufacturer', 'model', ...equipmentFields(kind)]);
            for (const symbol of EQUIPMENT_KINDS[kind]) expect({ kind, symbol, missing: libraryFieldsOf(symbol).filter((f) => !held.has(f)) }).toEqual({ kind, symbol, missing: [] });
        }
    });

    it('names the kinds a symbol takes; a fuse takes none', () => {
        expect(equipmentKindsFor('pv-string')).toEqual(['pv-module']);
        expect(equipmentKindsFor('inverter')).toEqual(['inverter']);
        expect(equipmentKindsFor('fuse')).toEqual([]);
        expect(libraryFieldsOf('fuse')).toEqual([]);
    });

    it("holds an entry to its kind's fields less the names and the per-design ones", () => {
        expect(equipmentFields('pv-module')).toContain('pmaxWp');
        expect(equipmentFields('pv-module')).not.toContain('manufacturer');
        expect(equipmentFields('combiner-box')).not.toContain('location');
        expect(equipmentFields('meter')).not.toContain('meterRole');
        expect(equipmentFields('battery')).not.toContain('modulesInSeries');
        for (const kind of EQUIPMENT_KIND_IDS) {
            for (const name of equipmentFields(kind)) expect((ELECTRICAL_FIELDS[name] as ElectricalFieldSpec).perDesign).toBeUndefined();
        }
    });
});

describe('the values', () => {
    it('take each field within its bounds, strictly, by kind', () => {
        const schema = equipmentValuesSchema('pv-module');
        expect(schema.safeParse(ENTRY.values).success).toBe(true);
        expect(schema.safeParse({ pmaxWp: 2_001 }).success).toBe(false);
        expect(schema.safeParse({ modulesInSeries: 10 }).success).toBe(false);
        expect(schema.safeParse({ ratedAcPowerKw: 5 }).success).toBe(false);
        expect(EquipmentInputSchema.safeParse({ kind: 'inverter', manufacturer: ' Huawei ', model: 'SUN2000', values: { mpptInputs: 2 } })).toMatchObject({
            success: true,
            data: { manufacturer: 'Huawei' },
        });
        expect(EquipmentInputSchema.safeParse({ kind: 'fuse', manufacturer: 'A', model: 'B', values: {} }).success).toBe(false);
        expect(EquipmentInputSchema.safeParse({ kind: 'inverter', manufacturer: ' ', model: 'B', values: {} }).success).toBe(false);
    });

    it('parse a typed value as the inspector does: decimal comma, options without regard to case, text within 120', () => {
        expect(parseFieldValue('49,5', ELECTRICAL_FIELDS.vocV)).toEqual({ ok: true, value: 49.5 });
        expect(parseFieldValue('lfp', ELECTRICAL_FIELDS.chemistry)).toEqual({ ok: true, value: 'LFP' });
        expect(parseFieldValue('LiPo', ELECTRICAL_FIELDS.chemistry)).toEqual({ ok: false, problem: 'option' });
        expect(parseFieldValue('2.5', ELECTRICAL_FIELDS.mpptInputs)).toEqual({ ok: false, problem: 'whole' });
        expect(parseFieldValue('', ELECTRICAL_FIELDS.vocV)).toEqual({ ok: true, value: undefined });
        expect(parseFieldValue('x'.repeat(121), ELECTRICAL_FIELDS.certificates)).toEqual({ ok: false, problem: 'tooLong' });
        expect(optionKey('1+2')).toBe('v1Plus2');
    });
});

describe('picking an entry', () => {
    it("copies the names and every library field onto a string, leaves its per-design fields and designation, and keeps the entry's id", () => {
        const props = { symbol: 'pv-string' as const, designation: 'PV1', modulesInSeries: 12, azimuthDeg: 180, maxSeriesFuseA: 20, vmpV: 40 };
        const change = equipmentChange(libraryFieldsOf('pv-string'), ENTRY);
        expect(change).toMatchObject({ manufacturer: 'Example Solar', model: 'ES-440', pmaxWp: 440, vocV: 49.5, equipmentId: 'eq1' });
        // Values the entry does not hold are taken off: two products' datasheets are never mixed.
        expect(change).toHaveProperty('maxSeriesFuseA', undefined);
        expect(change).toHaveProperty('vmpV', undefined);
        // A string has no module dimensions; per-design fields and the designation are not touched.
        for (const key of ['moduleWidthMm', 'modulesInSeries', 'azimuthDeg', 'tiltDeg', 'designation', 'symbol']) expect(change).not.toHaveProperty(key);
        const after: Record<string, unknown> = { ...props };
        for (const [k, v] of Object.entries(change)) if (v === undefined) delete after[k]; else after[k] = v;
        expect(electricalPropsSchema.safeParse(after).success).toBe(true);
        expect(after).toMatchObject({ designation: 'PV1', modulesInSeries: 12, azimuthDeg: 180 });
        expect(equipmentDifferences(libraryFieldsOf('pv-string'), after, ENTRY)).toEqual([]);
        expect(equipmentDifferences(libraryFieldsOf('pv-string'), { ...after, vocV: 50 }, ENTRY)).toEqual(['vocV']);
    });

    it("never copies the entry's remark onto a drawing (decision 567)", () => {
        for (const kind of EQUIPMENT_KIND_IDS) {
            for (const symbol of EQUIPMENT_KINDS[kind]) {
                const change = equipmentChange(libraryFieldsOf(symbol), { id: 'e1', manufacturer: 'M', model: 'X', values: {}, remark: 'Order through Ivan' } as Parameters<typeof equipmentChange>[1]);
                expect(change).not.toHaveProperty('remark');
                expect(JSON.stringify(change)).not.toContain('Ivan');
            }
        }
    });

    it('leaves a valid symbol valid, whatever values an entry of a kind it takes holds', () => {
        const kindAndSymbol = fc.constantFrom(...EQUIPMENT_KIND_IDS.flatMap((k) => EQUIPMENT_KINDS[k].map((s) => [k, s] as [EquipmentKind, string])));
        fc.assert(
            fc.property(kindAndSymbol, fc.integer({ min: 0, max: 2 ** 31 - 1 }), ([kind, symbol], seed) => {
                // Every library field at a value inside its bounds, chosen from the seed.
                const values: Record<string, number | string> = {};
                equipmentFields(kind).forEach((name, i) => {
                    const spec = ELECTRICAL_FIELDS[name] as ElectricalFieldSpec;
                    if ((seed >> i % 30) & 1) return;
                    values[name] = spec.kind === 'number' ? (spec.integer ? spec.min : (spec.min + spec.max) / 2) : spec.kind === 'enum' ? spec.options[seed % spec.options.length]! : 'Ref';
                });
                const change = equipmentChange(libraryFieldsOf(symbol), { id: 'e1', manufacturer: 'M', model: 'X', values });
                const props: Record<string, unknown> = { symbol, designation: 'D' };
                for (const [k, v] of Object.entries(change)) if (v !== undefined) props[k] = v;
                return electricalPropsSchema.safeParse(props).success;
            }),
        );
    });
});

describe("picking an array layout's module (#6913)", () => {
    it('takes what the module is, all of it held by the entry, and none of what the design says', () => {
        expect(ARRAY_LAYOUT_EQUIPMENT_KINDS).toEqual(['pv-module']);
        expect(ARRAY_LAYOUT_LIBRARY_FIELDS).toEqual(['manufacturer', 'model', 'moduleWidthMm', 'moduleHeightMm']);
        for (const kind of ARRAY_LAYOUT_EQUIPMENT_KINDS) expect(libraryFieldsOf(kind)).toEqual(expect.arrayContaining(ARRAY_LAYOUT_LIBRARY_FIELDS));
    });

    it("copies the names, the size and the entry's id, takes off a size the entry lacks, and leaves the rest and a layout the schema admits", () => {
        const before = changeArrayLayout(defaultArrayLayoutProps(50), { designation: 'Roof A', moduleWidthMm: 1000, moduleHeightMm: 1700, columnGapMm: 20, tiltDeg: 30 }, 50)!;
        const after = changeArrayLayout(before, equipmentChange(ARRAY_LAYOUT_LIBRARY_FIELDS, { ...ENTRY, values: { ...ENTRY.values, moduleHeightMm: 1762 } }), 50)!;
        const { w: _w, h: _h, ...kept } = before;
        expect(after).toEqual({ ...kept, manufacturer: 'Example Solar', model: 'ES-440', moduleWidthMm: 1134, moduleHeightMm: 1762, equipmentId: 'eq1', w: 345.2, h: 176.2 });
        expect(equipmentDifferences(ARRAY_LAYOUT_LIBRARY_FIELDS, after, ENTRY)).toEqual(['moduleHeightMm']);
        // An entry without a height leaves none of the last module's, so the layout is no longer drawn to scale.
        const unsized = changeArrayLayout(after, equipmentChange(ARRAY_LAYOUT_LIBRARY_FIELDS, ENTRY), 50)!;
        expect(unsized).not.toHaveProperty('moduleHeightMm');
        expect({ w: unsized.w, h: unsized.h }).toEqual({ w: 260, h: 132 });
    });
});

describe('the CSV', () => {
    it('reads a comma file with quotes, a header in any order and empty cells as no value', () => {
        const csv = ['model,manufacturer,vocV,pmaxWp,tempCoeffVocPctPerK', '"ES-440, black",Example Solar,49.5,440,-0.27', 'ES-450,"Example ""Solar""",,450,'].join('\r\n');
        expect(parseEquipmentCsv('pv-module', csv)).toEqual({
            problems: [],
            rows: [
                { line: 2, kind: 'pv-module', manufacturer: 'Example Solar', model: 'ES-440, black', values: { vocV: 49.5, pmaxWp: 440, tempCoeffVocPctPerK: -0.27 } },
                { line: 3, kind: 'pv-module', manufacturer: 'Example "Solar"', model: 'ES-450', values: { pmaxWp: 450 } },
            ],
        });
    });

    it('reads a semicolon file with decimal commas and a byte-order mark, and skips empty lines', () => {
        const csv = '﻿manufacturer;model;chemistry;usableEnergyKwh\n\nAcme;B5;lfp;4,8\n';
        expect(parseEquipmentCsv('battery', csv)).toEqual({ problems: [], rows: [{ line: 3, kind: 'battery', manufacturer: 'Acme', model: 'B5', values: { chemistry: 'LFP', usableEnergyKwh: 4.8 } }] });
    });

    it('names every refusal by line and column, and takes nothing from a file with any', () => {
        expect(parseEquipmentCsv('pv-module', 'manufacturer,model,colour,modulesInSeries,vocV,vocV\nA,B,red,1,1,1').problems).toEqual([
            { line: 1, column: 'colour', problem: 'unknownColumn' },
            { line: 1, column: 'modulesInSeries', problem: 'unknownColumn' },
            { line: 1, column: 'vocV', problem: 'duplicateColumn' },
        ]);
        expect(parseEquipmentCsv('pv-module', 'manufacturer,vocV\nA,1').problems).toEqual([{ line: 1, column: 'model', problem: 'missingColumn' }]);
        const result = parseEquipmentCsv('inverter', 'manufacturer,model,mpptInputs,maxDcVoltageV,acConnection\nA,B,2.5,1600,AC2\n,C,1,,\nA,B,1,,AC1\nD,E,1,,AC1,extra\nD,F,1,,AC1');
        expect(result.rows).toEqual([]);
        expect(result.problems).toEqual([
            { line: 2, column: 'mpptInputs', problem: 'whole' },
            { line: 2, column: 'maxDcVoltageV', problem: 'range' },
            { line: 2, column: 'acConnection', problem: 'option' },
            { line: 3, column: 'manufacturer', problem: 'required' },
            { line: 5, problem: 'extraCells' },
        ]);
        expect(parseEquipmentCsv('inverter', 'manufacturer,model\nA,B\nA,B').problems).toEqual([{ line: 3, problem: 'duplicateRow' }]);
        expect(parseEquipmentCsv('inverter', 'manufacturer,model\n"A,B').problems).toEqual([{ line: 2, problem: 'unterminatedQuote' }]);
        expect(parseEquipmentCsv('inverter', '').problems).toEqual([{ line: 1, problem: 'empty' }]);
        expect(parseEquipmentCsv('inverter', 'manufacturer,model\n').problems).toEqual([{ line: 1, problem: 'empty' }]);
        const many = ['manufacturer,model', ...Array.from({ length: EQUIPMENT_IMPORT_MAX_ROWS + 1 }, (_, i) => `A,M${i}`)].join('\n');
        expect(parseEquipmentCsv('inverter', many).problems).toEqual([{ line: EQUIPMENT_IMPORT_MAX_ROWS + 2, problem: 'tooManyRows' }]);
    });

    it('reads an optional remark column: each row its remark, an empty cell none, a file without it keeping remarks (decision 567)', () => {
        expect(parseEquipmentCsv('battery', 'manufacturer,model,Remark\nAcme,B5,"Spare, stock"\nAcme,B6,').rows).toEqual([
            { line: 2, kind: 'battery', manufacturer: 'Acme', model: 'B5', values: {}, remark: 'Spare, stock' },
            { line: 3, kind: 'battery', manufacturer: 'Acme', model: 'B6', values: {}, remark: null },
        ]);
        expect(parseEquipmentCsv('battery', 'manufacturer,model\nAcme,B5').rows[0]).not.toHaveProperty('remark');
        expect(parseEquipmentCsv('battery', `manufacturer,model,remark\nAcme,B5,${'x'.repeat(EQUIPMENT_REMARK_MAX + 1)}`).problems).toEqual([{ line: 2, column: 'remark', problem: 'tooLong' }]);
    });

    it('takes names that differ only by case as the same entry (decision 568)', () => {
        expect(equipmentNameKey('Acme', 'B-10')).toBe(equipmentNameKey('ACME', 'b-10'));
        expect(equipmentNameKey('Acme', 'B-10')).not.toBe(equipmentNameKey('Acme', 'B-11'));
        // The separator keeps a name from running into the other.
        expect(equipmentNameKey('Ac', 'meB')).not.toBe(equipmentNameKey('Acm', 'eB'));
        expect(parseEquipmentCsv('inverter', 'manufacturer,model\nAcme,B\nACME,b').problems).toEqual([{ line: 3, problem: 'duplicateRow' }]);
    });

    it("offers the kind's columns as its header", () => {
        expect(equipmentCsvHeader('pv-module').slice(0, 3)).toEqual(['manufacturer', 'model', 'pmaxWp']);
        expect(equipmentCsvHeader('pv-module').at(-1)).toBe('remark');
        expect(equipmentCsvHeader('battery')).not.toContain('modulesInSeries');
    });

    it('never throws, and every row it takes is a valid entry', () => {
        fc.assert(
            fc.property(fc.constantFrom(...EQUIPMENT_KIND_IDS), fc.string({ maxLength: 400 }), (kind, text) => {
                const { rows, problems } = parseEquipmentCsv(kind, `manufacturer,model,${equipmentFields(kind).slice(0, 3).join(',')}\n${text}`);
                if (problems.length > 0) return rows.length === 0;
                return rows.every((r) => EquipmentInputSchema.safeParse({ kind: r.kind, manufacturer: r.manufacturer, model: r.model, values: r.values, remark: r.remark }).success);
            }),
        );
    });
});
