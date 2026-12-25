/** Amounts as whole minor units: a total of a whole file is exact or it is nothing. */
const ZERO = BigInt(0);

/** A decimal text the schema has already accepted, times ten to `places`. */
export function scaled(text: string | null, places: number): bigint {
    const value = (text ?? '').trim();
    if (value === '') return ZERO;
    const [whole, fraction = ''] = value.replace(/^[+-]/, '').split('.');
    const size = BigInt(`${whole}${fraction.slice(0, places).padEnd(places, '0')}` || '0');
    return value.startsWith('-') ? -size : size;
}

export const cents = (text: string | null): bigint => scaled(text, 2);

/** Six places: the most a quantity in the format can have. */
export const quantity = (text: string | null): bigint => scaled(text, 6);

function shown(value: bigint, places: number): string {
    const digits = (value < ZERO ? -value : value).toString().padStart(places + 1, '0');
    return `${value < ZERO ? '-' : ''}${digits.slice(0, -places)}.${digits.slice(-places)}`;
}

export const money = (value: bigint): string => shown(value, 2);
export const amountOf = (value: bigint): string => shown(value, 6).replace(/\.?0+$/, '');
export { ZERO };
