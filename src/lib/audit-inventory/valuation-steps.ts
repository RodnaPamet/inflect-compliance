/**
 * HOW ONE FIGURE WAS WORKED OUT (Infleqt Audit 7c), step by step from what the client's
 * files say, so that anybody can do it again by hand. The calculation is one expression
 * rounded once (`repositories/AuditInventoryValuationSql.ts`); these are the same
 * numbers taken one at a time. A step carries on with the exact fraction and shows it
 * rounded to six decimals, and says so when that is not all of it, so the last step is
 * the stored figure to the last digit. Tests hold both to each other.
 *
 * Pure.
 */
import { toMillionths, fromMillionths } from '../audit-datasets/kinds';
import { LEV_FOR_ONE_EURO, rateBetween } from './valuation';

export type StepKind =
    /** The price or cost of one piece, as it stands in the file. */
    | 'IN_FILE'
    /** The same, of a price whose first day is after the list's. */
    | 'IN_FILE_LATER'
    /** What so many pieces came to together, for one. */
    | 'FOR_ONE'
    | 'WITHOUT_VAT'
    | 'LESS_DISCOUNT'
    | 'IN_CURRENCY'
    | 'LESS_COSTS'
    | 'TIMES_QUANTITY'
    /** What is carried less what is above. */
    | 'DIFFERENCE';

export interface WorkingStep {
    kind: StepKind;
    /** What is done to the figure of the step before, as somebody types it: `÷ 1.2`. Numbers are decimal text. */
    by: null | { sign: '×' | '÷' | '−'; number: string };
    /** `FOR_ONE`: the amount and the pieces. `LESS_COSTS`: the two percentages. The others: the percentage, or nothing. */
    of: string[];
    result: string;
    /** `result` is not all of it. The next step carries on with all of it. */
    rounded: boolean;
    currency: string;
}

const [ZERO, ONE, TWO] = [BigInt(0), BigInt(1), BigInt(2)];
const MILLION = BigInt(1_000_000);

/** A number as a fraction above zero below the line. */
class Fraction {
    constructor(
        readonly up: bigint,
        readonly down: bigint,
    ) {}
    static of = (text: string) => new Fraction(toMillionths(text), MILLION);
    times = (other: Fraction) => new Fraction(this.up * other.up, this.down * other.down);
    over = (other: Fraction) => new Fraction(this.up * other.down, this.down * other.up);
    /** Half away from zero, to six decimals. */
    millionths(): bigint {
        const size = this.up < ZERO ? -this.up : this.up;
        const whole = (size * MILLION * TWO + this.down) / (this.down * TWO);
        return this.up < ZERO ? -whole : whole;
    }
    exact = () => (this.up * MILLION) % this.down === ZERO;
}

const isNought = (percent: string) => toMillionths(percent) === ZERO;
/** 5 of a hundred taken off is times 0.95, and 20 put on is by 1.2. Exact: a percentage has two decimals. */
const part = (percents: readonly string[], sign: 1 | -1) => fromMillionths((toMillionths('100') + BigInt(sign) * percents.reduce((sum, percent) => sum + toMillionths(percent), ZERO)) / BigInt(100));

function walk(currency: string) {
    const steps: WorkingStep[] = [];
    let at = new Fraction(ONE, ONE);
    let inside = currency;
    const say = (kind: StepKind, by: WorkingStep['by'], of: string[] = []) => void steps.push({ kind, by, of, result: fromMillionths(at.millionths()), rounded: !at.exact(), currency: inside });
    return {
        steps,
        start(kind: 'IN_FILE' | 'IN_FILE_LATER', amount: string, pieces: string | null) {
            at = Fraction.of(amount);
            if (pieces === null || toMillionths(pieces) === MILLION) return say(kind, null);
            at = at.over(Fraction.of(pieces));
            say('FOR_ONE', null, [amount, pieces]);
        },
        withoutVat(rate: string | null) {
            if (rate === null || isNought(rate)) return;
            const by = part([rate], 1);
            at = at.over(Fraction.of(by));
            say('WITHOUT_VAT', { sign: '÷', number: by }, [rate]);
        },
        less(kind: 'LESS_DISCOUNT' | 'LESS_COSTS', percents: string[]) {
            if (percents.every(isNought)) return;
            const by = part(percents, -1);
            at = at.times(Fraction.of(by));
            say(kind, { sign: '×', number: by }, percents);
        },
        into(to: string) {
            if (to === inside) return;
            const inLev = to === 'BGN';
            at = inLev ? at.times(Fraction.of(LEV_FOR_ONE_EURO)) : at.over(Fraction.of(LEV_FOR_ONE_EURO));
            inside = to;
            say('IN_CURRENCY', { sign: inLev ? '×' : '÷', number: LEV_FOR_ONE_EURO });
        },
        times(quantity: string): bigint {
            at = at.times(Fraction.of(quantity));
            say('TIMES_QUANTITY', { sign: '×', number: quantity });
            return at.millionths();
        },
        /** From what is carried. Exact, because both are whole millionths. */
        difference(value: string, less: bigint) {
            steps.push({ kind: 'DIFFERENCE', by: null, of: [value, fromMillionths(less)], result: fromMillionths(toMillionths(value) - less), rounded: false, currency: inside });
        },
    };
}

export interface SellingToWork {
    quantity: string | null;
    value: string | null;
    /** In the file's currency and with its VAT; from sales, of the whole quantity sold. */
    priceInFile: string | null;
    laterPriceInFile: string | null;
    quantitySold: string | null;
    /** What the calculation says. Null: it was not worked out. */
    realisable: string | null;
}
/** What the whole quantity can be sold for, and what it is carried above that. Null: it was not worked out. */
export function sellingSteps(
    row: SellingToWork,
    choice: { sellingCost: string; completionCost: string; vatRate: string | null } & ({ from: 'PRICE_LIST'; discount: string; later: { used: boolean } } | { from: 'SALES' }),
    { file, list }: { file: string; list: string },
): WorkingStep[] | null {
    const { quantity, value, priceInFile, laterPriceInFile, quantitySold, realisable } = row;
    const later = choice.from === 'PRICE_LIST' && choice.later.used && laterPriceInFile !== null;
    const price = later ? laterPriceInFile : priceInFile;
    if (quantity === null || value === null || price === null || realisable === null || rateBetween(file, list) === null) return null;
    const work = walk(file);
    if (later) work.start('IN_FILE_LATER', price, null);
    else work.start('IN_FILE', price, choice.from === 'SALES' ? quantitySold : null);
    work.withoutVat(choice.vatRate);
    if (choice.from === 'PRICE_LIST') work.less('LESS_DISCOUNT', [choice.discount]);
    work.into(list);
    work.less('LESS_COSTS', [choice.sellingCost, choice.completionCost]);
    work.difference(value, work.times(quantity));
    return work.steps;
}

/** What the whole quantity would cost at the last purchase, and what it is carried above that. Null: it was not worked out. */
export function purchaseSteps(
    { quantity, value, costInFile, costPieces }: { quantity: string | null; value: string | null; costInFile: string | null; costPieces: string | null },
    vatRate: string | null,
    { file, list }: { file: string; list: string },
): WorkingStep[] | null {
    if (quantity === null || value === null || costInFile === null || rateBetween(file, list) === null) return null;
    const work = walk(file);
    work.start('IN_FILE', costInFile, costPieces);
    work.withoutVat(vatRate);
    work.into(list);
    work.difference(value, work.times(quantity));
    return work.steps;
}
