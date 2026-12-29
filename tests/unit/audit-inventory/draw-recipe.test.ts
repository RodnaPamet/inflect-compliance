/**
 * The formula an auditor puts in a spreadsheet to draw a sample again (Infleqt Audit
 * 7b), worked out in the numbers a spreadsheet has, against exact arithmetic.
 */
import { hitsFormula } from '@/app/t/[tenantSlug]/(app)/audits/inventory/counts/[countId]/draw-recipe';
import { fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';
import { drawByValuePlainly, type ListLine } from '../../helpers/inventory-draw-reference';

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

it('draws what exact arithmetic draws, also where a running total falls exactly on a hit', () => {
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
        onAHit += plain.drawn.filter(([, hitAt, runningTo]) => hitAt === runningTo).length;
        const naive = drawnWith(lines, (_, amount) => Math.floor((amount - Number(plain.startAt)) / Number(interval)));
        if (naive.join() !== plain.drawn.map(([code]) => code).join()) wrongBefore++;
    }
    expect(onAHit).toBeGreaterThan(1_000);
    // Divided as it is, a spreadsheet draws another line in many of these.
    expect(wrongBefore).toBeGreaterThan(10);
});

it('is written with the number signs of the language', () => {
    expect(hitsFormula('R', '4000.5', '10000', 'en')).toBe('INT(ROUND((R - 4000.5) * 1000000, 0) / 10000000000)');
    expect(hitsFormula('P', '4000.5', '3333.33', 'bg')).toBe('INT(ROUND((P - 4000,5) * 1000000; 0) / 3333330000)');
});
