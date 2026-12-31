/**
 * The formula an auditor puts in a spreadsheet to draw a sample again (Infleqt Audit
 * 7b), worked out in the numbers a spreadsheet has, against exact arithmetic.
 */
import { hitsFormula, hitsOnFormula, recipeOf } from '@/lib/audit-inventory/draw-recipe';
import { fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';
import en from '../../../messages/en.json';
import { centsIntoStep, drawByValuePlainly, drawInStepsPlainly, type ListLine } from '../../helpers/inventory-draw-reference';
import { countView } from '../../helpers/stock-count';

/** What the formula gives for an amount in its cell: the same operations on the same numbers. */
function inASpreadsheet(formula: string, cell: 'R' | 'P'): (amount: number) => number {
    const script = formula.replace('INT(', 'Math.floor(').replace('ROUND(', 'Math.round(').replace(/, 0\)/, ')');
    return new Function(cell, `return ${script};`) as (amount: number) => number;
}

/** The same numbers in every run. */
let seed = 5;
const next = (n: number) => Math.floor((seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 65_536) % n;

/** Codes drawn by the page's last two steps: R is rounded at each row. `hits` is asked of a running total. */
function drawnWith(lines: readonly ListLine[], hits: (cell: 'R' | 'P', amount: number) => number): string[] {
    const drawn: string[] = [];
    let before = 0;
    for (const { itemCode, quantity, unitCost } of lines) {
        const upTo = Math.round((before + Number(fromMillionths((toMillionths(quantity) * toMillionths(unitCost!)) / BigInt(1_000_000)))) * 1e6) / 1e6;
        if (hits('R', upTo) > hits('P', before)) drawn.push(itemCode);
        before = upTo;
    }
    return drawn;
}

it('of version 1 draws what exact arithmetic draws, also where a running total falls exactly on a hit', () => {
    let wrongBefore = 0;
    let onAHit = 0;
    for (let run = 0; run < 300; run++) {
        const cents = [1, 10, 33, 125, 99_999][next(5)]!;
        // Everything is so many times the same few cents, the start too: about each tenth total falls on a hit.
        const step = BigInt(cents) * BigInt(10_000);
        const interval = fromMillionths(step * BigInt(10));
        const lines: ListLine[] = Array.from({ length: 200 }, (_, i) => ({ itemCode: `A${i}`, quantity: '1', unitCost: fromMillionths(step * BigInt(1 + next(9))) }));
        const plain = drawByValuePlainly(lines, { byPlace: false, places: [] }, { interval }, BigInt(cents * (1 + next(10)) - 1));
        expect(plain.certain).toEqual([]);
        const cells = { R: inASpreadsheet(hitsFormula('R', plain.startAt!, interval, 'en'), 'R'), P: inASpreadsheet(hitsFormula('P', plain.startAt!, interval, 'en'), 'P') };
        expect({ run, drawn: drawnWith(lines, (cell, amount) => cells[cell](amount)) }).toEqual({ run, drawn: plain.drawn.map(([code]) => code) });
        onAHit += plain.drawn.filter(([, hitAt, , runningTo]) => hitAt === runningTo).length;
        const naive = drawnWith(lines, (_, amount) => Math.floor((amount - Number(plain.startAt)) / Number(interval)));
        if (naive.join() !== plain.drawn.map(([code]) => code).join()) wrongBefore++;
    }
    expect(onAHit).toBeGreaterThan(1_000);
    // Divided as it is, a spreadsheet draws another line in many of these.
    expect(wrongBefore).toBeGreaterThan(10);
});

it('of version 2 draws what exact arithmetic draws, with each amount as a spreadsheet holds it', () => {
    const rounded = (amount: number, digits: number) => Math.round(amount * 10 ** digits) / 10 ** digits;
    const seen = { onAHit: 0, twice: 0 };
    for (let run = 0; run < 300; run++) {
        const cents = [10, 33, 125, 99_999][next(4)]!;
        const step = BigInt(cents) * BigInt(10_000);
        const interval = fromMillionths(step * BigInt(3));
        const lines: ListLine[] = Array.from({ length: 200 }, (_, i) => ({ itemCode: `A${i}`, quantity: '1', unitCost: fromMillionths(run % 2 ? step * BigInt(1 + next(2)) : (step * BigInt(1 + next(299))) / BigInt(100)) }));
        const plain = drawInStepsPlainly(lines, { byPlace: false, places: [] }, { interval }, `run-${run}`);
        const J = Number(interval);
        const end = Number(plain.population);
        const H = Array.from({ length: Math.ceil(rounded(end / J, 9)) }, (_, k) => rounded(k * J + Number(centsIntoStep(`run-${run}`, k, BigInt(cents * 3))) / 100, 2));
        const drawn: Array<[string, number]> = [];
        let P = 0;
        for (const { itemCode, unitCost } of lines) {
            const R = rounded(P + Number(unitCost), 6);
            // COUNTIFS(H:H, ">"&P, H:H, "<="&R)
            const hits = H.filter((hit) => hit > P && hit <= R).length;
            if (hits > 0) drawn.push([itemCode, hits]);
            P = R;
        }
        expect({ run, drawn }).toEqual({ run, drawn: plain.drawn.map(([code, , second]) => [code, second === null ? 1 : 2]) });
        seen.onAHit += plain.drawn.filter(([, hitAt, second, runningTo]) => (second ?? hitAt) === runningTo).length;
        seen.twice += plain.drawn.filter(([, , second]) => second !== null).length;
    }
    expect(seen.onAHit).toBeGreaterThan(200);
    expect(seen.twice).toBeGreaterThan(200);
});

it('a count of version 1 is repeated from its start, one of version 2 from its seed, and one all certain from neither', () => {
    const t = (key: string, values: Record<string, string | number> = {}) => `${key} ${JSON.stringify(values)}`;
    const steps = (draw: object) => recipeOf(countView({ draw: { ...countView().draw!, ...draw } }), { t, field: String, number: String, decimal: String }, 'en').filter((step) => /^recipe\.(running|formula|steps|stepHash|hitsOn) /.test(step));
    expect(steps({})).toEqual(['recipe.running {}', `recipe.formula ${JSON.stringify({ ofR: hitsFormula('R', '4000.5', '10000', 'en'), ofP: hitsFormula('P', '4000.5', '10000', 'en'), millions: '10000000000' })}`]);
    const seed = '0123456789abcdef0123456789abcdef';
    // 2,500,000 less the 15,540 taken for certain, in steps of 10,000.
    expect(steps({ methodVersion: 2, seed, interval: '10000.00', startAt: '9829.47' })).toEqual([
        'recipe.running {}',
        'recipe.steps {"interval":"10000.00","count":249,"steps":"249"}',
        `recipe.stepHash {"seed":"${seed}","cents":"1000000","first":"9829.47"}`,
        'recipe.hitsOn {"formula":"COUNTIFS(H:H, \\">\\"&P, H:H, \\"<=\\"&R)"}',
    ]);
    // What the words ask for gives the hit they name.
    expect(centsIntoStep(seed, 0, BigInt(1_000_000))).toBe(BigInt(982_947));
    for (const part of ['{seed}, a new line (one character, LF) and the number of the step in digits only (0, 1, 2 and so on, with no separators)', 'base 16', 'that many cents and one more']) expect(en.auditInventoryCount.recipe.stepHash).toContain(part);
    expect(steps({ methodVersion: 2, seed: null, startAt: null })).toEqual([]);
    expect(steps({ startAt: null })).toEqual([]);
});

it('is written with the number signs of the language', () => {
    expect(hitsOnFormula('bg')).toBe('COUNTIFS(H:H; ">"&P; H:H; "<="&R)');
    expect(hitsFormula('R', '4000.5', '10000', 'en')).toBe('INT(ROUND((R - 4000.5) * 1000000, 0) / 10000000000)');
    expect(hitsFormula('P', '4000.5', '3333.33', 'bg')).toBe('INT(ROUND((P - 4000,5) * 1000000; 0) / 3333330000)');
});
