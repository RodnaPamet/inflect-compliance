/**
 * THE RESULTS OF A TEST COUNT, WRITTEN PLAINLY (Infleqt Audit 7b-2): the reference the
 * product's rules are held to. Every amount is a fraction, kept whole until it is
 * shown. It shares nothing with the product but the table of factors, which has a test
 * of its own.
 */
import { FACTORS } from '@/lib/audit-inventory/factors';

type Fraction = [of: bigint, by: bigint];
const N = (text: string): Fraction => {
    const [whole, decimals = ''] = text.replace('-', '').split('.') as [string, string?];
    const of = BigInt(whole + decimals);
    return [text.startsWith('-') ? -of : of, BigInt(`1${'0'.repeat(decimals.length)}`)];
};
const add = (a: Fraction, b: Fraction): Fraction => [a[0] * b[1] + b[0] * a[1], a[1] * b[1]];
const times = (a: Fraction, b: Fraction): Fraction => [a[0] * b[0], a[1] * b[1]];
const minus = (a: Fraction): Fraction => [-a[0], a[1]];
const over = (a: Fraction, b: Fraction): Fraction => (b[0] < BigInt(0) ? [-a[0] * b[1], a[1] * -b[0]] : [a[0] * b[1], a[1] * b[0]]);
const isBelow = (a: Fraction, b: Fraction) => a[0] * b[1] < b[0] * a[1];
const NONE: Fraction = [BigInt(0), BigInt(1)];
const total = (all: Fraction[]) => all.reduce(add, NONE);
/** Six places, half away from zero, without trailing zeros. */
const show = (a: Fraction): string => {
    const size = a[0] < BigInt(0) ? -a[0] : a[0];
    const digits = ((size * BigInt(10_000_000)) / a[1] + BigInt(5)).toString().slice(0, -1).padStart(7, '0');
    const text = `${digits.slice(0, -6) || '0'}.${digits.slice(-6)}`.replace(/\.?0+$/, '');
    return a[0] < BigInt(0) && text !== '0' ? `-${text}` : text;
};
const shown = (a: Fraction) => N(show(a));

export interface PlainLine {
    basis: 'CERTAIN' | 'DRAWN';
    /** Of the draw, that fell on it. */
    hits: 1 | 2;
    quantity: string;
    value: string;
    /** Of the client's goods. */
    counted: string;
    explained: string;
}

export const differenceOf = (line: PlainLine) => add(N(line.counted), minus(N(line.quantity)));
export const differenceText = (line: PlainLine) => show(differenceOf(line));
export const differenceValue = (line: PlainLine) => show(over(times(N(line.value), differenceOf(line)), N(line.quantity)));

export function plainByValue(lines: PlainLine[], draw: { interval: string; certainty: 95 | 90 | 80; tolerable: string; hits: boolean; rest: string }) {
    const step = N(draw.interval);
    const wrong = lines.map((line) => ({ ...line, share: over(add(differenceOf(line), minus(N(line.explained))), N(line.quantity)) }));
    const amounts = wrong.map((line) => ({ ...line, amount: shown(times(line.basis === 'CERTAIN' ? N(line.value) : line.hits === 2 ? add(step, step) : step, line.share)) }));
    const high = amounts.filter(({ share }) => share[0] < BigInt(0));
    const tooHigh = total(high.map(({ amount }) => amount));
    const tooLow = total(amounts.filter(({ share }) => share[0] > BigInt(0)).map(({ amount }) => amount));
    const shares = high.filter(({ basis }) => basis === 'DRAWN').flatMap(({ share, hits }) => (hits === 2 ? [minus(share), minus(share)] : [minus(share)]));
    shares.sort((a, b) => (isBelow(b, a) ? -1 : isBelow(a, b) ? 1 : 0));
    const factor = (i: number) => N(FACTORS[draw.certainty][i]!);
    const limit =
        shares.length > 100
            ? null
            : total([
                  draw.hits ? times(step, factor(0)) : NONE,
                  ...shares.map((share, i) => shown(times(times(step, add(factor(i + 1), minus(factor(i)))), share))),
                  minus(total(high.filter(({ basis }) => basis === 'CERTAIN').map(({ amount }) => amount))),
                  N(draw.rest),
              ]);
    const T = N(draw.tolerable);
    return {
        tooHigh: show(tooHigh),
        tooLow: show(tooLow),
        total: show(add(tooHigh, tooLow)),
        limit: limit && show(limit),
        verdict: isBelow(T, minus(tooHigh)) || isBelow(T, tooLow) ? 'PROJECTED_ABOVE' : limit === null ? 'TOO_MANY_ERRORS' : isBelow(T, limit) ? 'NOT_ENOUGH' : 'ENOUGH',
    };
}

export function plainAtRandom(lines: PlainLine[], populationValue: string) {
    const sampled = total(lines.map(({ value }) => N(value)));
    const carry = (isWanted: (amount: Fraction) => boolean) => {
        const errors = lines.map((line) => shown(over(times(N(line.value), add(differenceOf(line), minus(N(line.explained)))), N(line.quantity)))).filter(isWanted);
        return shown(over(times(total(errors), N(populationValue)), sampled));
    };
    const [tooHigh, tooLow] = [carry(([of]) => of < BigInt(0)), carry(([of]) => of > BigInt(0))];
    return { tooHigh: show(tooHigh), tooLow: show(tooLow), total: show(add(tooHigh, tooLow)) };
}
