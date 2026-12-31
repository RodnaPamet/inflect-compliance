/**
 * The multi-line drawing's terminals (Islestone module A34a; Islestone's
 * `tests/unit/electrical/multi-line.test.ts`, sub-phase 4.6h, same licensor; its
 * owner decision 404; `src/lib/pm/electrical/multi-line.ts`): every live
 * terminal drawn as its cores (+ and − on DC; L and N on single-phase AC; L1,
 * L2, L3 and N on three-phase AC; L1, L2 and L3 on medium voltage), earth and
 * data left one terminal, each core on its terminal's edge of the symbol's
 * outline, no two cores of a symbol meeting, the required cores, and a core
 * joined inside a symbol only to cores of its own name.
 */
import fc from 'fast-check';

import {
    CORE_IDS,
    CORE_LABELS,
    CORE_PITCH,
    coreOf,
    coreTerminalId,
    lineStyleOf,
    splitCoreTerminalId,
    symbolJoins,
    symbolTerminals,
    SYSTEM_CORES,
    terminalLabel,
} from '@/lib/pm/electrical/multi-line';
import {
    BOUND_TERMINAL_ID_PATTERN,
    canvasDocumentMetaSchema,
    ELECTRICAL_SYMBOL_IDS,
    ELECTRICAL_SYMBOLS,
    electricalSize,
    electricalTerminals,
    LINE_STYLES,
    TERMINAL_ID_PATTERN,
} from '@/lib/pm/electrical/spec';

const counts = fc.record({
    ways: fc.integer({ min: 1, max: 62 }),
    inputs: fc.integer({ min: 1, max: 32 }),
    mpptInputs: fc.integer({ min: 1, max: 32 }),
    taps: fc.integer({ min: 1, max: 8 }),
    connections: fc.integer({ min: 1, max: 8 }),
    dataPorts: fc.integer({ min: 1, max: 4 }),
    ringSwitches: fc.integer({ min: 1, max: 4 }),
    transformerFeeders: fc.integer({ min: 1, max: 4 }),
    acSystem: fc.constantFrom('AC1', 'AC3'),
    acConnection: fc.constantFrom('AC1', 'AC3'),
    system: fc.constantFrom('DC', 'AC1', 'AC3'),
});

const symbolProps = fc.tuple(fc.constantFrom(...ELECTRICAL_SYMBOL_IDS), counts).map(([symbol, values]) => ({ ...values, symbol }));

describe('the line style (4.6h)', () => {
    it('is single-line or multi-line, single-line when the document says nothing or something unknown', () => {
        expect(LINE_STYLES).toEqual(['singleLine', 'multiLine']);
        expect(lineStyleOf(undefined)).toBe('singleLine');
        expect(lineStyleOf({})).toBe('singleLine');
        expect(lineStyleOf({ lineStyle: 'multiLine' })).toBe('multiLine');
        expect(lineStyleOf({ lineStyle: 'singleLine' })).toBe('singleLine');
        expect(lineStyleOf({ lineStyle: 'threeLine' })).toBe('singleLine');
        expect(canvasDocumentMetaSchema.safeParse({ lineStyle: 'multiLine' }).success).toBe(true);
        expect(canvasDocumentMetaSchema.safeParse({ lineStyle: 'threeLine' }).success).toBe(false);
    });
});

describe('the cores of a terminal', () => {
    it('are the IEC 60445 designations of each system, earth and data left whole', () => {
        expect(SYSTEM_CORES).toEqual({ DC: ['plus', 'minus'], AC1: ['l', 'n'], AC3: ['l1', 'l2', 'l3', 'n'], MV: ['l1', 'l2', 'l3'], PE: [], DATA: [] });
        expect(CORE_IDS.map((c) => CORE_LABELS[c])).toEqual(['+', '−', 'L', 'L1', 'L2', 'L3', 'N']);
    });

    it("names a core `<terminal>.<core>`, a name a binding may hold and a single-line terminal may not", () => {
        for (const core of CORE_IDS) {
            const id = coreTerminalId('mppt-12', core);
            expect([BOUND_TERMINAL_ID_PATTERN.test(id), TERMINAL_ID_PATTERN.test(id)]).toEqual([true, false]);
            expect(splitCoreTerminalId(id)).toEqual({ parent: 'mppt-12', core });
        }
        expect(splitCoreTerminalId('dc')).toEqual({ parent: 'dc', core: null });
        expect(splitCoreTerminalId('dc.pe')).toEqual({ parent: 'dc.pe', core: null });
        expect(terminalLabel('dc.minus')).toBe('dc −');
        expect(terminalLabel('in.l2')).toBe('in L2');
        expect(terminalLabel('pe')).toBe('pe');
    });

    it('leaves a single-line drawing exactly as the spec draws it', () => {
        fc.assert(
            fc.property(symbolProps, (props) => {
                expect(symbolTerminals(props, 'singleLine')).toEqual(electricalTerminals(props));
                expect(symbolTerminals(props)).toEqual(electricalTerminals(props));
                const groups = (ELECTRICAL_SYMBOLS[props.symbol] as { joins?(v: unknown): string[][] }).joins?.(props) ?? [];
                expect(symbolJoins(props, 'singleLine')).toEqual(groups);
            }),
        );
    });

    it("draws every live terminal as its system's cores, each on its terminal's edge, carrying one designation, the required cores those of a required terminal but a three-phase neutral", () => {
        fc.assert(
            fc.property(symbolProps, (props) => {
                const single = electricalTerminals(props);
                const multi = symbolTerminals(props, 'multiLine');
                expect(multi).toHaveLength(single.reduce((n, t) => n + Math.max(1, SYSTEM_CORES[t.system].length), 0));
                expect(new Set(multi.map((t) => t.id)).size).toBe(multi.length);
                for (const t of single) {
                    const cores = SYSTEM_CORES[t.system];
                    if (cores.length === 0) {
                        expect(multi).toContainEqual(t);
                        continue;
                    }
                    const mine = multi.filter((m) => m.parent === t.id);
                    expect(mine.map((m) => m.id)).toEqual(cores.map((c) => coreTerminalId(t.id, c)));
                    expect(mine.filter((m) => !BOUND_TERMINAL_ID_PATTERN.test(m.id))).toEqual([]);
                    for (const m of mine) {
                        expect(m.system).toBe(t.system);
                        expect(m.role).toBe(t.role);
                        expect([m.polarity, m.phase, m.neutral].filter((v) => v !== undefined)).toHaveLength(1);
                        expect(coreOf(m)).toBe(splitCoreTerminalId(m.id).core);
                        // On the same edge of the outline, within the box.
                        if (t.y === 0 || t.y === 1) expect(m.y).toBe(t.y);
                        else expect(m.x).toBe(t.x);
                        expect(m.x).toBeGreaterThanOrEqual(0);
                        expect(m.x).toBeLessThanOrEqual(1);
                        expect(m.y).toBeGreaterThanOrEqual(0);
                        expect(m.y).toBeLessThanOrEqual(1);
                        const core = splitCoreTerminalId(m.id).core!;
                        expect(m.required === true).toBe(t.required === true && !(t.system === 'AC3' && core === 'n'));
                    }
                }
            }),
        );
    });

    it('keeps no two cores of a symbol nearer than its own pitch allows: at most CORE_PITCH apart within a terminal, never on top of one another', () => {
        fc.assert(
            fc.property(symbolProps, (props) => {
                const size = electricalSize(props);
                const multi = symbolTerminals(props, 'multiLine');
                for (let i = 0; i < multi.length; i += 1) {
                    for (let j = i + 1; j < multi.length; j += 1) {
                        const a = multi[i]!;
                        const b = multi[j]!;
                        const d = Math.hypot((a.x - b.x) * size.w, (a.y - b.y) * size.h);
                        // A core clamped to a corner may sit nearer; none meets another.
                        expect(d).toBeGreaterThan(1);
                        if (a.parent && a.parent === b.parent) expect(d).toBeLessThanOrEqual(CORE_PITCH * 3 + 1e-9);
                    }
                }
            }),
        );
    });

    it("joins a core inside a symbol only to the cores of its own name its terminal's join group reaches", () => {
        fc.assert(
            fc.property(symbolProps, (props) => {
                const single = (ELECTRICAL_SYMBOLS[props.symbol] as { joins?(v: unknown): string[][] }).joins?.(props) ?? [];
                const multi = symbolJoins(props, 'multiLine');
                const terminals = new Map(symbolTerminals(props, 'multiLine').map((t) => [t.id, t]));
                const seen = new Set<string>();
                for (const group of multi) {
                    const names = new Set(group.map((id) => coreOf(terminals.get(id)!) ?? ''));
                    expect(names.size).toBe(1);
                    const parents = group.map((id) => terminals.get(id)!.parent ?? id);
                    expect(single.some((g) => parents.every((p) => g.includes(p)))).toBe(true);
                    for (const id of group) {
                        expect(terminals.has(id)).toBe(true);
                        expect(seen.has(id)).toBe(false);
                        seen.add(id);
                    }
                }
                // Every terminal a single-line group joins is joined on the multi-line drawing, by each of its cores.
                for (const g of single) for (const id of g) for (const t of terminals.values()) if ((t.parent ?? t.id) === id) expect(seen.has(t.id)).toBe(true);
            }),
        );
    });

    it('draws a fuse on DC as + and − at each end, a three-phase breaker with four cores an end, and an MV switch with three', () => {
        expect(symbolTerminals({ symbol: 'fuse' }, 'multiLine').map((t) => t.id)).toEqual(['a.plus', 'a.minus', 'b.plus', 'b.minus']);
        expect(symbolJoins({ symbol: 'fuse' }, 'multiLine')).toEqual([['a.plus', 'b.plus'], ['a.minus', 'b.minus']]);
        expect(symbolTerminals({ symbol: 'breaker', system: 'AC3' }, 'multiLine').filter((t) => t.parent === 'a').map((t) => t.id)).toEqual(['a.l1', 'a.l2', 'a.l3', 'a.n']);
        expect(symbolTerminals({ symbol: 'mv-circuit-breaker' }, 'multiLine').filter((t) => t.parent === 'a').map((t) => t.id)).toEqual(['a.l1', 'a.l2', 'a.l3']);
        // The PV string's + and − sit 3 units either side of its single-line `dc` terminal.
        const pv = symbolTerminals({ symbol: 'pv-string' }, 'multiLine');
        const size = electricalSize({ symbol: 'pv-string' });
        const dc = electricalTerminals({ symbol: 'pv-string' })[0]!;
        expect(pv.filter((t) => t.parent === 'dc').map((t) => Math.round((t.x - dc.x) * size.w))).toEqual([-3, 3]);
    });
});
