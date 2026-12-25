/**
 * Presenting exact cents in thousands (Inflect Business P18.3).
 *
 * Rounding each line alone leaves columns that do not add up. Here a group's
 * total is rounded, and the lines are rounded down and then up again where
 * the remainder is largest until they add to it. Whatever a line ends up
 * presenting other than its own rounded value is stated, never hidden.
 */
const ZERO = BigInt(0);
const ONE = BigInt(1);

/** Half away from zero. */
export function roundToUnit(minor: bigint, unit: bigint): bigint {
    const abs = minor < ZERO ? -minor : minor;
    const q = abs / unit + (abs % unit * BigInt(2) >= unit ? ONE : ZERO);
    return minor < ZERO ? -q : q;
}

/**
 * Whole units per line that add up to the rounded total of the lines.
 * Lines with equal remainders are taken in the order given.
 */
export function presentInUnits(amounts: readonly bigint[], unit: bigint): bigint[] {
    const floors = amounts.map((a) => (a % unit < ZERO ? a / unit - ONE : a / unit));
    const total = amounts.reduce((s, a) => s + a, ZERO);
    let missing = roundToUnit(total, unit) - floors.reduce((s, f) => s + f, ZERO);
    const byRemainder = amounts
        .map((a, i) => ({ i, rest: a - floors[i] * unit }))
        .sort((x, y) => (x.rest === y.rest ? x.i - y.i : x.rest > y.rest ? -1 : 1));
    const out = [...floors];
    for (const { i } of byRemainder) {
        if (missing <= ZERO) break;
        out[i] += ONE;
        missing -= ONE;
    }
    return out;
}
