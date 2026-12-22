/**
 * The checks' arithmetic (Islestone module A34a; Islestone's
 * `tests/unit/electrical/checks/calculations.test.ts`, sub-phase 4.6c, same
 * licensor; `src/lib/pm/electrical/checks/calculations.ts`): the map's formulas
 * at worked values, and the properties a reader relies on (a colder site, a
 * longer string, a longer cable, more strings never lower the figure; the RCD
 * types' order).
 */
import fc from 'fast-check';

import {
    currentFromKva,
    dcAcRatio,
    designShortCircuitCurrent,
    operatingCurrent,
    rcdTypeSuffices,
    reverseCurrent,
    stringPowerKw,
    stringVocMax,
    voltageAt,
    voltageDropPct,
} from '@/lib/pm/electrical/checks/calculations';

const beta = fc.double({ min: -0.6, max: -0.1, noNaN: true });
const temp = fc.double({ min: -40, max: 25, noNaN: true });

describe('the electrical calculations', () => {
    it('gives the worked values', () => {
        // 10 modules of 37 V at -0.28 %/K and -10 °C: 370 × (1 + 0.0028 × 35) = 406.26 V.
        expect(stringVocMax(10, 37, -0.28, -10)).toBeCloseTo(406.26, 6);
        expect(voltageAt(10, 31, -0.28, 70)).toBeCloseTo(310 * (1 - 0.0028 * 45), 9);
        expect(designShortCircuitCurrent([{ np: 2, iscA: 13.6 }])).toBeCloseTo(34, 9);
        expect(operatingCurrent([{ np: 1, impA: 12.9 }, { np: 2, impA: 10 }])).toBeCloseTo(32.9, 9);
        // Three equal strings: (3 − 1) × 1.25 × Isc.
        expect(reverseCurrent([{ np: 3, iscA: 10 }], 10)).toBeCloseTo(25, 9);
        expect(reverseCurrent([{ np: 1, iscA: 10 }], 10)).toBe(0);
        expect(stringPowerKw(10, 2, 400)).toBe(8);
        expect(dcAcRatio(6, 5)).toBeCloseTo(1.2, 9);
        // DC: 2 × 20 m × 12.9 A × 0.0225 ÷ 4 mm² = 2.9025 V of 310 V.
        expect(voltageDropPct({ system: 'DC', lengthM: 20, currentA: 12.9, crossSectionMm2: 4, material: 'Cu', voltageV: 310 })).toBeCloseTo((2.9025 / 310) * 100, 9);
        expect(voltageDropPct({ system: 'AC3', lengthM: 10, currentA: 10, crossSectionMm2: 2.5, material: 'Al', voltageV: 400 })).toBeCloseTo(((Math.sqrt(3) * 10 * 10 * 0.036) / 2.5 / 400) * 100, 9);
        expect(currentFromKva(23, 'AC1')).toBeCloseTo(100, 9);
        expect(currentFromKva(400 * Math.sqrt(3) * 10 / 1000, 'AC3')).toBeCloseTo(10, 9);
    });

    it('raises Voc,max as the site gets colder and the string longer', () => {
        fc.assert(
            fc.property(fc.integer({ min: 1, max: 40 }), fc.double({ min: 5, max: 80, noNaN: true }), beta, temp, temp, (ns, voc, b, t1, t2) => {
                const [cold, warm] = t1 <= t2 ? [t1, t2] : [t2, t1];
                expect(stringVocMax(ns, voc, b, cold)).toBeGreaterThanOrEqual(stringVocMax(ns, voc, b, warm) - 1e-9);
                expect(stringVocMax(ns + 1, voc, b, cold)).toBeGreaterThan(stringVocMax(ns, voc, b, cold));
                // At STC the coefficient plays no part.
                expect(voltageAt(ns, voc, b, 25)).toBeCloseTo(ns * voc, 9);
            }),
        );
    });

    it('never gives a negative reverse current, and more strings never lower it', () => {
        fc.assert(
            fc.property(fc.integer({ min: 1, max: 20 }), fc.double({ min: 0, max: 30, noNaN: true }), (n, isc) => {
                const now = reverseCurrent([{ np: n, iscA: isc }], isc);
                expect(now).toBeGreaterThanOrEqual(0);
                expect(reverseCurrent([{ np: n + 1, iscA: isc }], isc)).toBeGreaterThanOrEqual(now - 1e-9);
            }),
        );
    });

    it('scales the voltage drop with the length and the current, and lowers it with the cross-section', () => {
        const input = fc.record({
            system: fc.constantFrom('DC' as const, 'AC1' as const, 'AC3' as const),
            lengthM: fc.double({ min: 0, max: 1000, noNaN: true }),
            currentA: fc.double({ min: 0, max: 500, noNaN: true }),
            crossSectionMm2: fc.constantFrom(1.5, 2.5, 4, 6, 10),
            material: fc.constantFrom('Cu' as const, 'Al' as const),
            voltageV: fc.double({ min: 12, max: 1500, noNaN: true }),
        });
        fc.assert(
            fc.property(input, (i) => {
                const d = voltageDropPct(i);
                expect(d).toBeGreaterThanOrEqual(0);
                expect(voltageDropPct({ ...i, lengthM: i.lengthM * 2 })).toBeCloseTo(d * 2, 6);
                expect(voltageDropPct({ ...i, crossSectionMm2: i.crossSectionMm2 * 2 })).toBeLessThanOrEqual(d + 1e-12);
                expect(voltageDropPct({ ...i, material: 'Al' })).toBeGreaterThanOrEqual(voltageDropPct({ ...i, material: 'Cu' }) - 1e-12);
            }),
        );
    });

    it('lets a type B RCD answer a type A requirement, never the reverse, and an AC type answer neither', () => {
        expect(rcdTypeSuffices('none', 'AC')).toBe(true);
        expect(rcdTypeSuffices('A', 'A')).toBe(true);
        expect(rcdTypeSuffices('A', 'F')).toBe(true);
        expect(rcdTypeSuffices('A', 'B')).toBe(true);
        expect(rcdTypeSuffices('A', 'AC')).toBe(false);
        expect(rcdTypeSuffices('B', 'B')).toBe(true);
        expect(rcdTypeSuffices('B', 'A')).toBe(false);
        expect(rcdTypeSuffices('B', 'F')).toBe(false);
        expect(rcdTypeSuffices('B', 'AC')).toBe(false);
    });
});
