/**
 * The steps that draw the lines of a count again, from the client's file and what the
 * count keeps (Infleqt Audit 7b), in the words and the number signs of whoever reads.
 * The page and the Excel file give the same ones.
 */
import type { CountView, DrawRecord } from '@/app-layer/usecases/audit-inventory-counts';
import { fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';
import { aboutHowMany } from './draw';

export interface RecipeWords {
    /** Of `auditInventoryCount`. */
    t: (key: string, values?: Record<string, string | number>) => string;
    /** A column of a stock list. */
    field: (name: string) => string;
    number: (value: number) => string;
    /** Decimal text with at least so many decimals. */
    decimal: (value: string, digits?: number) => string;
}

/**
 * How many hits fell on an item, as a spreadsheet counts them (version 2). The hits are in
 * column H. Everything compared was rounded as the steps say, so what is equal is equal
 * while the list is worth less than a billion.
 */
export function hitsOnFormula(locale: string): string {
    const separator = locale === 'bg' ? ';' : ',';
    return `COUNTIFS(${['H:H', '">"&P', 'H:H', '"<="&R'].join(`${separator} `)})`;
}

/**
 * How many hits lie at or below a running total, less one, as a spreadsheet works it
 * out. A spreadsheet holds amounts in twos, where 0.1 has no end, so both sides are
 * whole millionths: it is right to the last one while the list is worth less than a billion. For version 1.
 */
export function hitsFormula(cell: 'R' | 'P', start: string, interval: string, locale: string): string {
    const [mark, separator] = locale === 'bg' ? [',', ';'] : ['.', ','];
    return `INT(ROUND((${cell} - ${start.replace('.', mark)}) * 1000000${separator} 0) / ${toMillionths(interval)})`;
}

function fileSteps({ draw, list }: CountView, { t, field, number }: RecipeWords): string[] {
    const open = t('recipe.open', { file: draw!.file?.name ?? list!.label });
    const { reading } = draw!;
    if (!reading) return [open];
    const first = number(reading.firstLine ?? reading.headerLine + 1);
    const outside = reading.leftOutAbove + reading.leftOutBelow;
    const rows = [
        ...(reading.sheet === null ? [] : [t('recipe.sheet', { sheet: reading.sheet })]),
        t('recipe.headers', { row: number(reading.headerLine) }),
        reading.lastLine === null ? t('recipe.rowsToEnd', { first }) : t('recipe.rowsTo', { first, last: number(reading.lastLine) }),
        ...(outside > 0 ? [t('recipe.rowsLeftOut', { count: outside })] : []),
    ];
    const headerOf = new Map(reading.columns.map(({ field: name, header }) => [name, header]));
    const [amount, quantity, unitCost] = [headerOf.get('amount'), headerOf.get('quantity') ?? '', headerOf.get('unitCost')];
    return [
        open,
        rows.join(' '),
        t('recipe.columns', { columns: reading.columns.map(({ field: name, column, header }) => t('recipe.column', { field: field(name), column: number(column), header })).join('; ') }),
        t('recipe.tidy'),
        ...(amount !== undefined && unitCost !== undefined ? [t('recipe.valueEither', { amount, quantity, unitCost })] : amount !== undefined ? [t('recipe.valueAmount', { amount })] : unitCost !== undefined ? [t('recipe.valuePrice', { quantity, unitCost })] : []),
    ];
}

/** From the running totals on: the hits, and what they fell on. */
function hitSteps({ methodVersion, seed, rounds }: DrawRecord, start: string, interval: string, { t, number, decimal }: RecipeWords, locale: string): string[] {
    if (methodVersion === 1) return [t('recipe.formula', { ofR: hitsFormula('R', start, interval, locale), ofP: hitsFormula('P', start, interval, locale), millions: String(toMillionths(interval)) })];
    const last = rounds.at(-1)!;
    const steps = aboutHowMany(fromMillionths(toMillionths(last.total) - toMillionths(last.takenValue)), interval);
    return [
        t('recipe.steps', { interval: decimal(interval, 2), count: steps, steps: number(steps) }),
        t('recipe.stepHash', { seed: seed!, cents: String(toMillionths(interval) / BigInt(10_000)), first: decimal(start, 2) }),
        t('recipe.hitsOn', { formula: hitsOnFormula(locale) }),
    ];
}

export function recipeOf(count: CountView, words: RecipeWords, locale: string): string[] {
    const { t, number, decimal } = words;
    const draw = count.draw!;
    const units = { count: draw.populationUnits, units: number(draw.populationUnits) };
    const certain = count.lines.filter(({ basis }) => basis === 'CERTAIN').length;
    const [start, interval] = [draw.startAt, draw.interval ?? '0'];
    return [
        ...fileSteps(count, words),
        t(draw.byPlace ? 'recipe.addUpPlace' : 'recipe.addUp'),
        ...(count.places.length > 0 ? [t('recipe.places')] : []),
        ...(count.method === 'VALUE'
            ? [
                  t('recipe.leaveOutValue', units),
                  t(draw.asked === null ? 'recipe.certain' : 'recipe.certainRounds', { interval: decimal(interval, 2), count: certain, units: number(certain), asked: number(draw.asked ?? 0), rounds: draw.rounds.length }),
                  // Without a start nothing was left to draw from by chance.
                  ...(start === null ? [] : [t('recipe.running'), ...hitSteps(draw, start, interval, words, locale)]),
              ]
            : [t('recipe.leaveOutRandom', units), t('recipe.hash', { seed: draw.seed ?? '' }), t('recipe.first', { count: draw.asked ?? 0, units: number(draw.asked ?? 0) })]),
    ];
}
