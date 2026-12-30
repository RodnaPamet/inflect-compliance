/**
 * What a valuation says, in sentences (Infleqt Audit 7c), in the words and the number
 * signs of whoever reads. The page and the Excel file say the same.
 *
 * "Nothing was found" is said only of what was tested, with how much that was. What was
 * not compared, and what could not be tested, says so. Pure.
 */
import { fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';
import { withoutSign } from './result-groups';
import { VALUATION_FOUND, nothingFound, type FoundOutcome, type ItemsAt, type NotTested, type TestedOf, type ValuationFigures, type ValuationParameters } from './valuation';
import type { WorkingStep } from './valuation-steps';

export interface ValuationTexts {
    /** Of `auditInventoryValuation`. */
    t: (key: string, values?: Record<string, string | number>) => string;
    number: (value: number) => string;
    /** A percentage or a quantity, with every digit. */
    decimal: (value: string) => string;
    /** An amount with its currency, in cents and with its minus. */
    cents: (amount: string) => string;
}

const HALF_A_CENT = BigInt(5_000);
const ZERO = BigInt(0);

/** How large a difference is, without a sign. What would be read as 0.00 says that it is not nothing. */
export function sizeSaid(amount: string, { t, cents }: ValuationTexts): string {
    const size = withoutSign(amount);
    return toMillionths(size) > ZERO && toMillionths(size) < HALF_A_CENT ? t('lessThan', { amount: cents('0.01') }) : cents(size);
}
export const itemsSaid = (count: number, { t, number }: ValuationTexts) => t('items', { count, items: number(count) });

/** What items are carried at. Of some nothing is known, or not everything: then it is at least that much, and never 0.00. */
export function carriedSaid({ value, unknown }: Pick<NotTested<string>, 'value' | 'unknown'>, { t, cents }: ValuationTexts): string {
    if (unknown === 0) return cents(value);
    return toMillionths(value) === ZERO ? t('value.unknown') : t('value.atLeast', { value: cents(value) });
}

/** What one comparison came to: how much was found, or what stands in its place. */
export function foundSaid(outcome: FoundOutcome, tested: TestedOf, { items, amount }: { items: number; amount: string }, words: ValuationTexts): string {
    const { t, number } = words;
    if (items > 0) return t('said.found', { outcome: t(`outcome.${outcome}`), items: itemsSaid(items, words), amount: sizeSaid(amount, words) });
    const nothing = nothingFound(tested, outcome);
    return t(`said.${nothing.said}.${outcome}`, nothing.said === 'NONE_OF' ? { count: nothing.of, tested: number(nothing.of) } : {});
}

/** The whole of a valuation in a few sentences: each comparison, how much it could look at, and how much it could not. */
export function valuationSaid(tested: TestedOf, found: Record<FoundOutcome, { items: number; amount: string }>, notTested: ItemsAt & { unknown: number }, words: ValuationTexts): string[] {
    const { t, number, cents } = words;
    const [side, of] = tested.selling ? (['selling', tested.selling] as const) : (['purchases', tested.purchases] as const);
    return [
        // The list's own arithmetic is said when something is off in it, or when it is all there was to test.
        ...VALUATION_FOUND.filter((outcome) => outcome !== 'DOES_NOT_MULTIPLY' || found[outcome].items > 0 || (tested.selling === null && tested.purchases === null)).map((outcome) => foundSaid(outcome, tested, found[outcome], words)),
        ...(of === null ? [] : [t(`said.tested.${side}`, { items: number(of.items), all: number(tested.all.items), value: cents(of.value), allValue: cents(tested.all.value) })]),
        ...(notTested.items > 0 ? [t('said.notTested', { items: itemsSaid(notTested.items, words), value: carriedSaid(notTested, words) })] : []),
    ];
}

// ─── How it is worked out ───

/** What one step does, in a few words. */
export function stepSaid({ kind, of, result, currency }: Pick<WorkingStep, 'kind' | 'of' | 'result' | 'currency'>, side: 'selling' | 'purchase', { t, decimal }: ValuationTexts): string {
    const [first, second] = of.map((one) => decimal(one));
    switch (kind) {
        case 'IN_FILE':
        case 'FOR_ONE':
        case 'TIMES_QUANTITY':
            return t(`step.${kind}.${side}`);
        case 'WITHOUT_VAT':
        case 'LESS_DISCOUNT':
            return t(`step.${kind}`, { percent: first! });
        case 'IN_CURRENCY':
            return t('step.IN_CURRENCY', { currency });
        case 'LESS_COSTS':
            return of[1] === '0' ? t('step.LESS_SELLING', { percent: first! }) : of[0] === '0' ? t('step.LESS_COMPLETION', { percent: second! }) : t('step.LESS_COSTS', { selling: first!, completion: second! });
        case 'DIFFERENCE':
            return t(`step.DIFFERENCE.${result === '0' ? 'same' : result.startsWith('-') ? 'below' : 'above'}`);
        default:
            return t(`step.${kind}`);
    }
}

/** Half of the last of so many decimals: up to that much a file that shows no more of them can be off. */
const halfOf = (decimals: number) => fromMillionths(BigInt(10) ** BigInt(6 - decimals) / BigInt(2)) || '0';

/**
 * How much of a difference is only the rounding of the file's own numbers. A column with
 * six decimals has nothing after them that a file could have lost here.
 */
export function roundingSaid({ purchases, arithmetic }: Pick<ValuationFigures, 'purchases' | 'arithmetic'>, { t, decimal, number }: ValuationTexts): string[] {
    const said = (key: string, decimals: number) => (decimals >= 6 ? [] : [t(key, { half: decimal(halfOf(decimals)), decimals: number(decimals) })]);
    return [
        ...(purchases ? [...said('rounding.purchase', purchases.decimals), ...said('rounding.purchaseAmount', purchases.amountDecimals)] : []),
        ...(arithmetic ? said('rounding.own', arithmetic.decimals) : []),
    ];
}

/** What sales of these days show of the goods that were there on the day of the list. */
export function salesDaysSaid(selling: ValuationParameters['selling'], listDay: string): 'AFTER' | 'BEFORE' | 'SOME_BEFORE' | null {
    if (selling?.from !== 'SALES') return null;
    return selling.firstDay > listDay ? 'AFTER' : selling.lastDay <= listDay ? 'BEFORE' : 'SOME_BEFORE';
}
