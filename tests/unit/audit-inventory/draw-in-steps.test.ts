/**
 * What a new random start in each step does for a sample by value (Infleqt Audit 7b,
 * version 2), over thousands of seeds. The walks here are the reference the SQL is
 * held to, hit for hit, in `tests/integration/audit-inventory-draw.test.ts`.
 */
import { FACTOR_FOR_NO_ERRORS } from '@/lib/audit-inventory/draw';
import { centsIntoStep, drawByValuePlainly, drawInStepsPlainly, type ListLine } from '../../helpers/inventory-draw-reference';
import { mulberry32 } from '../../helpers/pm-seeded-random';

const ALL = { byPlace: false, places: [] };
const listOf = (values: readonly number[]): ListLine[] => values.map((cents, i) => ({ itemCode: `A${i}`, quantity: '1', unitCost: String(cents / 100) }));

it('every step has exactly one hit, inside it', () => {
    const random = mulberry32(7);
    let twice = 0;
    for (let run = 0; run < 400; run++) {
        const J = 1 + Math.floor(random() * 5_000);
        const lines = listOf(Array.from({ length: 1 + Math.floor(random() * 60) }, () => 1 + Math.floor(random() * J * 1.1)));
        const { hits, drawn, pastTheEnd, startAt } = drawInStepsPlainly(lines, ALL, { interval: String(J / 100) }, `s${run}`);
        const rest = lines.map(({ unitCost }) => Math.round(Number(unitCost) * 100)).filter((cents) => cents < J).reduce((a, b) => a + b, 0);
        const inCents = hits.map((hit) => Math.round(Number(hit) * 100));
        // The step a hit is in, counted as the page says it: above its beginning and up to its end.
        expect(inCents.map((hit) => Math.ceil(hit / J) - 1)).toEqual(Array.from({ length: Math.ceil(rest / J) }, (_, k) => k));
        // Each draws one unit, but one past the end; never three draw the same.
        const seconds = drawn.filter(([, , second]) => second !== null).length;
        expect(drawn.length + seconds + pastTheEnd).toBe(hits.length);
        expect(pastTheEnd).toBeLessThanOrEqual(1);
        expect(startAt).toBe(hits[0] ?? null);
        twice += seconds;
    }
    expect(twice).toBeGreaterThan(200);
});

it('the cents into a step are even over it, and one step says nothing of the next', () => {
    const [J, seeds] = [10, 20_000];
    const [first, together] = [new Array<number>(J).fill(0), new Array<number>(J * J).fill(0)];
    for (let i = 0; i < seeds; i++) {
        const [one, two] = [0, 1].map((step) => Number(centsIntoStep(`even-${i}`, step, BigInt(J))) - 1) as [number, number];
        first[one]!++;
        together[one * J + two]!++;
    }
    const chiSquare = (counts: number[]) => counts.reduce((sum, n) => sum + (n - seeds / counts.length) ** 2 / (seeds / counts.length), 0);
    // The 99.9% points with 9 and 99 degrees of freedom.
    expect(chiSquare(first)).toBeLessThan(27.9);
    expect(chiSquare(together)).toBeLessThan(148.2);
});

it('over many seeds each item is hit in proportion to its value, wherever it stands in the list', () => {
    // In steps of 1.00: items that end where a step does, that cross into the next one, and one that is nearly a whole step.
    const values = [30, 70, 55, 99, 1, 80, 45, 12, 60, 98];
    const lines = listOf(values);
    const hits = new Array<number>(values.length).fill(0);
    const seeds = 6_000;
    for (let i = 0; i < seeds; i++) for (const [name, , second] of drawInStepsPlainly(lines, ALL, { interval: '1' }, `share-${i}`).drawn) hits[Number(name.slice(1))]! += second === null ? 1 : 2;
    // Four standard deviations of a yes or no at most.
    hits.forEach((times, i) => expect(Math.abs(times / seeds - values[i]! / 100)).toBeLessThan(4 * Math.sqrt(0.25 / seeds)));
});

it('books that are too high by the tolerable misstatement pass unseen no oftener than the certainty allows, also in a list that repeats as the step does', () => {
    // Twelve shops with the same four items, worth one step together. The first is not there at all: 12 x 25 = 300 too high, which is three steps, the most at 95%.
    const lines = Array.from({ length: 12 }, (_, shop) => ['WRONG', 'B', 'C', 'D'].map((what): ListLine => ({ itemCode: `${what}-${shop}`, quantity: '1', unitCost: '25' }))).flat();
    expect(FACTOR_FOR_NO_ERRORS[95]).toBe('3.00');
    const unseen = (drawn: ReadonlyArray<readonly [string, ...unknown[]]>) => !drawn.some(([name]) => name.startsWith('WRONG'));
    const seeds = 4_000;
    let missed = { oneStart: 0, inSteps: 0 };
    for (let i = 0; i < seeds; i++) {
        missed = {
            oneStart: missed.oneStart + Number(unseen(drawByValuePlainly(lines, ALL, { interval: '100' }, BigInt(i * 7)).drawn)),
            inSteps: missed.inSteps + Number(unseen(drawInStepsPlainly(lines, ALL, { interval: '100' }, `unseen-${i}`).drawn)),
        };
    }
    // One start for the whole list misses it in three draws of four. In steps it is 0.75 to the 12th, 3.2%.
    expect(missed.oneStart / seeds).toBeGreaterThan(0.7);
    expect(missed.inSteps / seeds).toBeLessThan(0.05);
});
