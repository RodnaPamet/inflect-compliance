/**
 * Makes the factors by which a sample by value is judged (Infleqt Audit 7b-2), and
 * prints them as `src/lib/audit-inventory/factors.ts` holds them:
 *
 *     npx tsx scripts/audit-inventory-factors.ts
 *
 * The factor for `n` errors found, at a certainty of `c`, is the smallest number with
 * two decimals for which finding `n` errors or fewer, when so many are expected, has a
 * chance of no more than `1 - c` (Poisson). `tests/unit/audit-inventory/results.test.ts`
 * holds the table to that rule by another way.
 */
const ERRORS_MAX = 100;

/** The chance of `n` or fewer when `expected` are expected. */
function chanceOfUpTo(n: number, expected: number): number {
    let term = Math.exp(-expected);
    let sum = term;
    for (let i = 1; i <= n; i++) {
        term *= expected / i;
        sum += term;
    }
    return sum;
}

for (const certainty of [95, 90, 80]) {
    const factors: string[] = [];
    // Each factor is above the one before it, so the search goes on from there.
    let hundredths = 0;
    for (let n = 0; n <= ERRORS_MAX; n++) {
        while (chanceOfUpTo(n, hundredths / 100) > (100 - certainty) / 100) hundredths++;
        factors.push((hundredths / 100).toFixed(2));
    }
    const rows = Array.from({ length: Math.ceil(factors.length / 20) }, (_, i) => `        '${factors.slice(i * 20, (i + 1) * 20).join(' ')}',`);
    process.stdout.write(`    ${certainty}: table(\n${rows.join('\n')}\n    ),\n`);
}
