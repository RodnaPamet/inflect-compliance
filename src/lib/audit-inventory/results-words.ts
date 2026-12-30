/**
 * What the results of a test count come to, in sentences (Infleqt Audit 7b-2), in the
 * words and the number signs of whoever reads. The page and the Excel file say the same.
 *
 * A sentence about the books always says what it is about: the sample speaks of what
 * was drawn from, never of what was left out.
 */
import { toMillionths } from '@/lib/audit-datasets/kinds';
import type { LeftOut } from './draw';
import { withoutSign } from './result-groups';
import type { FiguresThen, OpenLines, Projection, Verdict } from './results';

export interface ResultsWords {
    /** Of `auditInventoryCount`. */
    t: (key: string, values?: Record<string, string | number>) => string;
    number: (value: number) => string;
    /** An amount with its currency, in cents. */
    cents: (amount: string) => string;
    place: (place: string) => string;
}

const HALF_A_CENT = BigInt(5_000);
/** Without a sign. What would be read as 0.00 says that it is not nothing. */
function sizeSaid(amount: string, { t, cents }: ResultsWords): string {
    const size = withoutSign(amount);
    return toMillionths(size) > BigInt(0) && toMillionths(size) < HALF_A_CENT ? t('results.lessThan', { amount: cents('0.01') }) : cents(size);
}

/** Which way the books are wrong and by how much; both ways when there are errors both ways, because one does not undo the other. */
export function booksSaid({ tooHigh, tooLow, errors }: { tooHigh: string; tooLow: string; errors: number }, words: ResultsWords): string {
    const { t } = words;
    if (errors === 0) return t('results.books.NONE');
    const [high, low] = [tooHigh !== '0', tooLow !== '0'];
    if (!high && !low) return t('results.books.WITHOUT_VALUE');
    if (high && low) return t('results.books.BOTH', { high: sizeSaid(tooHigh, words), low: sizeSaid(tooLow, words) });
    return high ? t('results.books.BELOW', { amount: sizeSaid(tooHigh, words) }) : t('results.books.ABOVE', { amount: sizeSaid(tooLow, words) });
}

/** The one sentence about a sample by value, with the names and the amounts of the figures beside it. */
export function verdictSaid(verdict: Verdict, figures: { tooHigh: string; tooLow: string; errors: number; limit: string | null }, { certainty, tolerable }: { certainty: number; tolerable: string }, words: ResultsWords): string {
    const { t, cents } = words;
    return t(`results.verdict.${verdict}`, { percent: certainty, tolerable: cents(tolerable), limit: figures.limit === null ? '' : cents(figures.limit), said: booksSaid(figures, words) });
}

/** What a sample speaks of: how much was drawn from, the places when some were chosen, and what it says nothing about. */
export function scopeSaid(draw: { populationUnits: number; populationValue: string | null; leftOut: readonly LeftOut[] }, places: readonly string[], words: ResultsWords): string[] {
    const { t, number, cents, place } = words;
    const itemsOf = (units: number) => t('draw.leftOutOf', { count: units, units: number(units) });
    const units = itemsOf(draw.populationUnits);
    return [
        draw.populationValue === null ? t('results.scope.fromItems', { units }) : t('results.scope.from', { units, value: cents(draw.populationValue) }),
        ...(places.length === 0 ? [] : [t('results.scope.places', { places: places.map(place).join(', ') })]),
        ...(draw.leftOut.length === 0 ? [] : [t('results.scope.leftOut', { what: draw.leftOut.map(({ reason, units: left, value }) => `${t(`draw.reason.${reason}`)}: ${itemsOf(left)}${value === null ? '' : `, ${cents(value)}`}`).join('; ') })]),
    ];
}

/** That some lines were drawn twice, and what they stand for. Null: none was. */
export function drawnTwiceSaid(lines: number, { t, number }: Pick<ResultsWords, 't' | 'number'>): string | null {
    return lines === 0 ? null : t('draw.twice', { count: lines, lines: number(lines) });
}

/** What a shortage can go by without a decision about it. Beside the figures and in what a reviewer confirms. */
export const otherwiseSaid = ({ checkedOtherwise, saidOtherwise }: Pick<Projection['lines'], 'checkedOtherwise' | 'saidOtherwise'>, { t, number }: ResultsWords) =>
    ([['CHECKED_OTHERWISE', 'results.checkedOtherwise', checkedOtherwise], ['SAID_OTHERWISE', 'results.saidOtherwise', saidOtherwise]] as const).flatMap(([group, key, count]) => (count === 0 ? [] : [{ group, text: t(key, { count: number(count) }) }]));

const ASKS = ['toCount', 'undecided', 'notCounted', 'needsComparison', 'notInList'] as const satisfies ReadonlyArray<keyof OpenLines>;

/** What a conclusion leaves open. Damaged goods are none of it. */
export const openSaid = (open: OpenLines, { t, number }: ResultsWords): string[] => ASKS.flatMap((what) => (open[what] === 0 ? [] : [t(`conclusion.open.${what}`, { count: number(open[what]) })]));

/** The figures a conclusion was given on. */
export function thenSaid({ why, said, open }: FiguresThen, draw: { certainty: number | null; tolerable: string | null } | null, words: ResultsWords): string[] {
    const { t, cents } = words;
    const figures = said === null
        ? [t(`results.noProjection.${why ?? 'NO_LIST'}`)]
        : [
              `${t('results.figure.total')}: ${cents(said.total)}, ${booksSaid(said, words)}.`,
              ...(said.limit === null ? [] : [`${t('results.figure.limit')}: ${cents(said.limit)}.`]),
              ...(said.verdict === null || draw?.certainty == null || draw.tolerable === null ? [] : [verdictSaid(said.verdict, said, { certainty: draw.certainty, tolerable: draw.tolerable }, words)]),
          ];
    return [...figures, ...openSaid(open, words)];
}
