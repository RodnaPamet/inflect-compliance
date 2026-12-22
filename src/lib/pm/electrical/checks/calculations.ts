/**
 * The electrical checks' arithmetic (Islestone module A34a; Islestone's
 * `src/lib/electrical/checks/calculations.ts`, sub-phase 4.6c, same licensor;
 * its owner decisions 406 and 407; the 4.6 map's "Calculations"): pure functions
 * of numbers, each the formula the map gives, no table from a standard. `run.ts`
 * gathers their inputs from the drawing and judges the answers against the
 * limits; these only compute. Every function is property-tested
 * (`tests/unit/pm/electrical/checks/calculations.test.ts`).
 *
 * Client-safe, pure and clock-free.
 */

/** Standard test conditions' cell temperature (°C): a datasheet's values are at it. */
export const STC_TEMP_C = 25;
/**
 * The factor on a string's short-circuit current for its design current (the
 * map: "1.25 in IEC 62548-1's design current and NEC 690.8").
 */
export const DESIGN_CURRENT_FACTOR = 1.25;
/**
 * Resistivity at the conductor's working temperature (Ω·mm²/m), as IEC
 * 60364-5-52's Annex G is reproduced: 1.25 times the value at 20 °C.
 */
export const RESISTIVITY = { Cu: 0.0225, Al: 0.036 } as const;
export type ConductorMaterial = keyof typeof RESISTIVITY;
/** The LV network's nominal voltages (V): single-phase to neutral, three-phase between lines. */
export const NOMINAL_AC_VOLTAGE = { AC1: 230, AC3: 400 } as const;

/**
 * A voltage at a cell temperature: `ns × v × (1 + β/100 × (t − 25))`, where
 * `v` is the datasheet's voltage at STC (Voc or Vmp) and `β` its temperature
 * coefficient in %/K (negative for crystalline silicon, so the voltage rises
 * as the cell cools).
 */
export function voltageAt(ns: number, voltageStcV: number, betaPctPerK: number, cellTempC: number): number {
    return ns * voltageStcV * (1 + (betaPctPerK / 100) * (cellTempC - STC_TEMP_C));
}

/** A string's highest open-circuit voltage: Voc at the lowest design temperature (the map's Voc,max). */
export function stringVocMax(ns: number, vocV: number, betaPctPerK: number, minDesignTempC: number): number {
    return voltageAt(ns, vocV, betaPctPerK, minDesignTempC);
}

/** Parallel strings' design short-circuit current: `1.25 × Σ Np × Isc`. */
export function designShortCircuitCurrent(strings: ReadonlyArray<{ np: number; iscA: number }>): number {
    return DESIGN_CURRENT_FACTOR * strings.reduce((sum, s) => sum + s.np * s.iscA, 0);
}

/** Parallel strings' operating current: `Σ Np × Imp`. */
export function operatingCurrent(strings: ReadonlyArray<{ np: number; impA: number }>): number {
    return strings.reduce((sum, s) => sum + s.np * s.impA, 0);
}

/**
 * The reverse current one string of a parallel group can be fed by the
 * others: `1.25 × (Σ Np × Isc − Isc)`, for `n` equal strings `(n − 1) × 1.25 ×
 * Isc` (the map's "String fuses needed").
 */
export function reverseCurrent(strings: ReadonlyArray<{ np: number; iscA: number }>, ownIscA: number): number {
    const total = strings.reduce((sum, s) => sum + s.np * s.iscA, 0);
    return Math.max(0, DESIGN_CURRENT_FACTOR * (total - ownIscA));
}

/** The array's STC power over the inverter's rated AC power (`Σ Ns × Np × Pmax ÷ Pac`), both in kW. */
export function dcAcRatio(arrayKw: number, ratedAcKw: number): number {
    return arrayKw / ratedAcKw;
}

/** One string's STC power (kW): `Ns × Np × Pmax`. */
export function stringPowerKw(ns: number, np: number, pmaxWp: number): number {
    return (ns * np * pmaxWp) / 1_000;
}

/**
 * A conductor's voltage drop as a percentage of its circuit's voltage. DC and
 * single-phase AC: `ΔU = 2 × L × I × ρ ÷ S` (out and back); three-phase AC:
 * `ΔU = √3 × L × I × ρ ÷ S`, at a power factor of 1 (an inverter's usual
 * output), so the reactance term of the map's formula is zero. `L` is the
 * route's length (m), `S` the cross-section (mm²).
 */
export function voltageDropPct(input: {
    system: 'DC' | 'AC1' | 'AC3';
    lengthM: number;
    currentA: number;
    crossSectionMm2: number;
    material: ConductorMaterial;
    voltageV: number;
}): number {
    const rho = RESISTIVITY[input.material];
    const factor = input.system === 'AC3' ? Math.sqrt(3) : 2;
    const dropV = (factor * input.lengthM * input.currentA * rho) / input.crossSectionMm2;
    return (dropV / input.voltageV) * 100;
}

/** A three-phase or single-phase current from an apparent power (kVA) at the network's voltage. */
export function currentFromKva(kva: number, system: 'AC1' | 'AC3'): number {
    const v = NOMINAL_AC_VOLTAGE[system];
    return system === 'AC3' ? (kva * 1_000) / (Math.sqrt(3) * v) : (kva * 1_000) / v;
}

/**
 * Whether the RCD drawn is of a type the inverter's manufacturer asks for: a
 * type B covers a type A requirement (and F lies between), never the reverse;
 * an AC type answers neither. "none" asks for nothing.
 */
export function rcdTypeSuffices(required: 'none' | 'A' | 'B', drawn: 'AC' | 'A' | 'F' | 'B'): boolean {
    if (required === 'none') return true;
    if (required === 'A') return drawn === 'A' || drawn === 'F' || drawn === 'B';
    return drawn === 'B';
}
