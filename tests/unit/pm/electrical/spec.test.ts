/**
 * The electrical spec (Islestone module A34a; Islestone's
 * `tests/unit/electrical/spec.test.ts`, sub-phase 4.6a, same licensor;
 * `src/lib/pm/electrical/spec.ts`): one table, two validators that cannot drift
 * (tldraw's, key by key, and the module's Zod, per symbol), every symbol's
 * terminals on its box's outline and within the cap, and every symbol's field a
 * declared field.
 */
import fc from 'fast-check';

import {
    BOARD_WAY_TERMINALS_MAX,
    canvasDocumentMetaSchema,
    DESIGN_BASIS_FIELDS,
    designBasisOf,
    designBasisSchema,
    CONDUCTOR_FIELDS,
    CONDUCTOR_SHAPE_PROPS,
    conductorPropsSchema,
    defaultConductorProps,
    defaultElectricalProps,
    ELECTRICAL_FIELDS,
    ELECTRICAL_SHAPE_PROPS,
    ELECTRICAL_SYMBOL_IDS,
    ELECTRICAL_SYMBOLS,
    ELECTRICAL_TERMINALS_MAX,
    electricalPropsSchema,
    MEDIUM_VOLTAGE_GROUP,
    electricalSize,
    electricalTerminals,
    symbolFields,
    TERMINAL_ID_PATTERN,
    type ElectricalFieldSpec,
} from '@/lib/pm/electrical/spec';

/** tldraw's view of a shape's props: every declared key validated, no other key. */
function tldrawAccepts(validators: Record<string, { validate(v: unknown): unknown }>, props: Record<string, unknown>): boolean {
    try {
        for (const key of Object.keys(props)) {
            const validator = validators[key];
            if (!validator) return false;
            validator.validate(props[key]);
        }
        for (const key of Object.keys(validators)) validators[key]!.validate(props[key]);
        return true;
    } catch {
        return false;
    }
}

/** The largest valid value of a field (an enum's last option, a text at its cap). */
function largest(spec: ElectricalFieldSpec): number | string {
    if (spec.kind === 'number') return spec.max;
    if (spec.kind === 'enum') return spec.options[spec.options.length - 1]!;
    return 'x'.repeat(spec.max);
}

describe('the electrical symbols', () => {
    it('are the LV set of decision 400, about thirty, and the utility-scale MV set of 4.6f', () => {
        const lv = ELECTRICAL_SYMBOL_IDS.filter((id) => ELECTRICAL_SYMBOLS[id].group !== MEDIUM_VOLTAGE_GROUP);
        expect(lv.length).toBeGreaterThanOrEqual(25);
        expect(lv.length).toBeLessThanOrEqual(32);
        expect(ELECTRICAL_SYMBOL_IDS.filter((id) => ELECTRICAL_SYMBOLS[id].group === MEDIUM_VOLTAGE_GROUP)).toEqual([
            'mv-transformer',
            'ring-main-unit',
            'mv-switchgear',
            'mv-circuit-breaker',
            'mv-current-transformer',
            'protection-relay',
            'mv-grid-connection',
        ]);
    });

    it("gives the MV symbols MV terminals and LV voltages none of them: a transformer's LV side is AC3, its MV side MV, and its windings do not conduct to each other", () => {
        const terminals = (symbol: (typeof ELECTRICAL_SYMBOL_IDS)[number]) => electricalTerminals({ symbol }).map((tm) => [tm.id, tm.system, tm.role]);
        expect(terminals('mv-transformer')).toEqual([
            ['lv', 'AC3', 'in'],
            ['mv', 'MV', 'out'],
            ['pe', 'PE', 'both'],
        ]);
        expect(ELECTRICAL_SYMBOLS['mv-transformer']).not.toHaveProperty('joins');
        expect(terminals('ring-main-unit')).toEqual([
            ['ring-1', 'MV', 'both'],
            ['ring-2', 'MV', 'both'],
            ['feeder-1', 'MV', 'both'],
            ['pe', 'PE', 'both'],
        ]);
        expect(electricalTerminals({ symbol: 'mv-switchgear', incomingFeeders: 16, outgoingFeeders: 32 })).toHaveLength(49);
        expect(terminals('mv-circuit-breaker').map(([id]) => id)).toEqual(['a', 'b', 'trip']);
        expect(terminals('mv-grid-connection')[0]).toEqual(['supply', 'MV', 'both']);
        expect(ELECTRICAL_SYMBOLS['mv-grid-connection'].procured).toBe(false);
        // No MV symbol carries a manufacturer or a model (so none needs an equipment library kind), or a field holding operator data.
        for (const id of ELECTRICAL_SYMBOL_IDS.filter((s) => ELECTRICAL_SYMBOLS[s].group === MEDIUM_VOLTAGE_GROUP)) {
            const names = symbolFields(id).map((f) => f.name);
            expect(names).not.toContain('manufacturer');
            expect(names).not.toContain('prospectiveShortCircuitKa');
        }
    });

    it('bounds a medium voltage above 1 kV and at most 52 kV, on both sides', () => {
        for (const [v, ok] of [[0.4, false], [1, true], [20, true], [52, true], [110, false]] as const) {
            const props = { symbol: 'ring-main-unit', designation: '', ratedVoltageKv: v };
            expect(electricalPropsSchema.safeParse(props).success).toBe(ok);
            expect(tldrawAccepts(ELECTRICAL_SHAPE_PROPS, props)).toBe(ok);
        }
        expect(conductorPropsSchema.safeParse({ ...defaultConductorProps(), system: 'MV' }).success).toBe(true);
        expect(tldrawAccepts(CONDUCTOR_SHAPE_PROPS, { ...defaultConductorProps(), system: 'MV' })).toBe(true);
    });

    it.each(ELECTRICAL_SYMBOL_IDS)('%s: its fields are declared, once each, and its terminals sit on its outline with unique ids', (symbol) => {
        const fields = symbolFields(symbol).map((f) => f.name);
        expect(new Set(fields).size).toBe(fields.length);
        for (const name of fields) expect(ELECTRICAL_FIELDS).toHaveProperty(name);
        // At its defaults and with every count at its largest.
        const max = { symbol, designation: '', ...Object.fromEntries(symbolFields(symbol).map((f) => [f.name, largest(ELECTRICAL_FIELDS[f.name])])) };
        for (const props of [defaultElectricalProps(symbol), max]) {
            const terminals = electricalTerminals(props);
            const { w, h } = electricalSize(props);
            expect(w).toBeGreaterThan(0);
            expect(h).toBeGreaterThan(0);
            expect(terminals.length).toBeGreaterThanOrEqual(1);
            expect(terminals.length).toBeLessThanOrEqual(ELECTRICAL_TERMINALS_MAX);
            expect(new Set(terminals.map((t) => t.id)).size).toBe(terminals.length);
            expect(terminals.filter((t) => !TERMINAL_ID_PATTERN.test(t.id))).toEqual([]);
            for (const t of terminals) {
                expect(t.x === 0 || t.x === 1 || t.y === 0 || t.y === 1).toBe(true);
                expect(t.x).toBeGreaterThanOrEqual(0);
                expect(t.x).toBeLessThanOrEqual(1);
                expect(t.y).toBeGreaterThanOrEqual(0);
                expect(t.y).toBeLessThanOrEqual(1);
            }
            // The two validators agree on the symbol at its defaults and at its largest values.
            expect(electricalPropsSchema.safeParse(props).success).toBe(true);
            expect(tldrawAccepts(ELECTRICAL_SHAPE_PROPS, props)).toBe(true);
        }
    });

    it("draws a distribution board's ways up to the cap, its incomer and its earth beside them", () => {
        const board = (ways: number) => electricalTerminals({ symbol: 'distribution-board', ways });
        expect(board(4).filter((t) => t.id.startsWith('way-'))).toHaveLength(4);
        expect(board(96).filter((t) => t.id.startsWith('way-'))).toHaveLength(BOARD_WAY_TERMINALS_MAX);
        expect(board(96)).toHaveLength(ELECTRICAL_TERMINALS_MAX);
        expect(electricalTerminals({ symbol: 'inverter', mpptInputs: 32 }).filter((t) => t.id.startsWith('mppt-'))).toHaveLength(32);
    });

    it('carries what a terminal carries from the symbol: a three-phase inverter has an AC3 terminal', () => {
        expect(electricalTerminals({ symbol: 'inverter', acConnection: 'AC3' }).find((t) => t.id === 'ac')?.system).toBe('AC3');
        expect(electricalTerminals({ symbol: 'inverter' }).find((t) => t.id === 'ac')?.system).toBe('AC1');
    });

    it('refuses a count past its bounds without drawing it (an example the fuzzing found: FC_SEED=1995367516)', () => {
        for (const symbol of ['hybrid-inverter', 'inverter', 'combiner-box', 'distribution-board'] as const) {
            for (const n of [519313294, 3023600075138512, 33, 1_000]) {
                const props = { symbol, designation: '', mpptInputs: n, inputs: n, ways: n };
                expect(() => electricalTerminals(props)).not.toThrow();
                expect(electricalTerminals(props).length).toBeLessThanOrEqual(ELECTRICAL_TERMINALS_MAX);
            }
        }
        expect(electricalPropsSchema.safeParse({ symbol: 'hybrid-inverter', designation: '', mpptInputs: 519313294 }).success).toBe(false);
    });

    it("refuses on both sides any value outside its field's bounds, and on the module's side a field another symbol has", () => {
        fc.assert(
            fc.property(fc.constantFrom(...ELECTRICAL_SYMBOL_IDS), fc.nat(), fc.oneof(fc.double({ noNaN: false }), fc.string(), fc.constant(null), fc.boolean()), (symbol, pick, value) => {
                const fields = symbolFields(symbol);
                const field = fields[pick % fields.length]!;
                const spec = ELECTRICAL_FIELDS[field.name] as ElectricalFieldSpec;
                const props = { symbol, designation: '', [field.name]: value };
                const valid =
                    spec.kind === 'number'
                        ? typeof value === 'number' && Number.isFinite(value) && value >= spec.min && value <= spec.max && (!spec.integer || Number.isInteger(value))
                        : spec.kind === 'enum'
                          ? typeof value === 'string' && spec.options.includes(value)
                          : typeof value === 'string' && value.length <= spec.max;
                expect(electricalPropsSchema.safeParse(props).success).toBe(valid);
                expect(tldrawAccepts(ELECTRICAL_SHAPE_PROPS, props)).toBe(valid);
            }),
        );
        // A module's field on an inverter: tldraw takes it key by key; the module's schema does not.
        expect(electricalPropsSchema.safeParse({ symbol: 'inverter', designation: '', vocV: 40 }).success).toBe(false);
        expect(ELECTRICAL_SYMBOLS.inverter.fields.map((f) => f.name)).not.toContain('vocV');
    });
});

describe('the conductor', () => {
    it('starts straight and DC between two points, valid on both sides', () => {
        const props = defaultConductorProps();
        expect(conductorPropsSchema.safeParse(props).success).toBe(true);
        expect(tldrawAccepts(CONDUCTOR_SHAPE_PROPS, props)).toBe(true);
    });

    it('takes each of its fields within bounds and refuses each outside, on both sides', () => {
        for (const [name, spec] of Object.entries(CONDUCTOR_FIELDS) as Array<[string, ElectricalFieldSpec]>) {
            const ok = { ...defaultConductorProps(), [name]: largest(spec) };
            expect(conductorPropsSchema.safeParse(ok).success).toBe(true);
            expect(tldrawAccepts(CONDUCTOR_SHAPE_PROPS, ok)).toBe(true);
            const bad = { ...defaultConductorProps(), [name]: spec.kind === 'number' ? spec.max + 1 : spec.kind === 'enum' ? 'nope' : 'x'.repeat(spec.max + 1) };
            expect(conductorPropsSchema.safeParse(bad).success).toBe(false);
            expect(tldrawAccepts(CONDUCTOR_SHAPE_PROPS, bad)).toBe(false);
        }
    });
});

describe('what the checks read from the spec (4.6c)', () => {
    const counts = fc.record({
        ways: fc.integer({ min: 1, max: 12 }),
        inputs: fc.integer({ min: 1, max: 12 }),
        mpptInputs: fc.integer({ min: 1, max: 8 }),
        taps: fc.integer({ min: 1, max: 8 }),
        connections: fc.integer({ min: 1, max: 8 }),
        dataPorts: fc.integer({ min: 1, max: 4 }),
        acSystem: fc.constantFrom('AC1', 'AC3'),
        acConnection: fc.constantFrom('AC1', 'AC3'),
        system: fc.constantFrom('DC', 'AC1', 'AC3'),
    });

    it("joins only a symbol's own terminals, each in one group, and never an earth or data terminal to a live one", () => {
        fc.assert(
            fc.property(fc.constantFrom(...ELECTRICAL_SYMBOL_IDS), counts, (symbol, values) => {
                const props = { ...values, symbol };
                const terminals = electricalTerminals(props);
                const ids = new Set(terminals.map((tm) => tm.id));
                const groups = (ELECTRICAL_SYMBOLS[symbol] as { joins?(v: unknown): string[][] }).joins?.(props) ?? [];
                const seen = new Set<string>();
                for (const group of groups) {
                    const systems = new Set(group.map((id) => terminals.find((tm) => tm.id === id)?.system));
                    for (const id of group) {
                        expect(ids.has(id)).toBe(true);
                        expect(seen.has(id)).toBe(false);
                        seen.add(id);
                    }
                    const earthOrData = [...systems].some((s) => s === 'PE' || s === 'DATA');
                    if (earthOrData) expect(systems.size).toBe(1);
                }
            }),
        );
    });

    it('requires the terminals a single-line diagram cannot leave free, no earth terminal but an earth\'s own, and no data terminal but a protection relay\'s measuring and trip (decision 585)', () => {
        const required = (symbol: (typeof ELECTRICAL_SYMBOL_IDS)[number]) =>
            electricalTerminals({ symbol })
                .filter((tm) => tm.required)
                .map((tm) => tm.id);
        expect(required('pv-string')).toEqual(['dc']);
        expect(required('fuse')).toEqual(['a', 'b']);
        expect(required('inverter')).toEqual(['ac']);
        expect(required('hybrid-inverter')).toEqual([]);
        expect(required('spd')).toEqual(['line', 'pe']);
        expect(required('earth-electrode')).toEqual(['pe']);
        expect(required('protection-relay')).toEqual(['measuring', 'trip']);
        for (const symbol of ELECTRICAL_SYMBOL_IDS) {
            for (const tm of electricalTerminals({ symbol })) {
                if (tm.required && tm.system === 'PE') expect(symbol === 'spd' || symbol === 'earth-electrode').toBe(true);
                // The one decided exception to 4.6c's rule 5 (decision 585): a relay's measuring and trip terminals.
                if (tm.system === 'DATA') expect(tm.required === true).toBe(symbol === 'protection-relay' && (tm.id === 'measuring' || tm.id === 'trip'));
            }
        }
    });

    it("bounds the design basis and refuses anything else in the document's meta", () => {
        for (const [name, spec] of Object.entries(DESIGN_BASIS_FIELDS)) {
            expect(designBasisSchema.safeParse({ [name]: spec.min }).success).toBe(true);
            expect(designBasisSchema.safeParse({ [name]: spec.max }).success).toBe(true);
            expect(designBasisSchema.safeParse({ [name]: spec.max + 1 }).success).toBe(false);
            expect(designBasisSchema.safeParse({ [name]: spec.min - 1 }).success).toBe(false);
        }
        expect(designBasisSchema.safeParse({ snowLoad: 1 }).success).toBe(false);
        expect(canvasDocumentMetaSchema.safeParse({}).success).toBe(true);
        expect(canvasDocumentMetaSchema.safeParse({ designBasis: { minDesignTempC: -10 }, other: true }).success).toBe(false);
        expect(designBasisOf({ designBasis: { minDesignTempC: -10, maxCellTempC: 70 } })).toEqual({ minDesignTempC: -10, maxCellTempC: 70 });
        expect(designBasisOf({ designBasis: { minDesignTempC: 'cold' } })).toEqual({});
        expect(designBasisOf(null)).toEqual({});
    });

    it('lets an inverter state the DC/AC ratio its manufacturer allows', () => {
        expect(ELECTRICAL_SYMBOLS.inverter.fields.find((f) => f.name === 'maxDcAcRatio')).toMatchObject({ neededForChecks: true });
        expect(ELECTRICAL_SYMBOLS['hybrid-inverter'].fields.map((f) => f.name)).toContain('maxDcAcRatio');
        expect(electricalPropsSchema.safeParse({ symbol: 'inverter', designation: '', maxDcAcRatio: 1.3 }).success).toBe(true);
        expect(electricalPropsSchema.safeParse({ symbol: 'inverter', designation: '', maxDcAcRatio: 6 }).success).toBe(false);
    });
});
