/** Whether a text is a value of one of the schema's simple types. */
import { quote } from './findings';
import type { Builtin, Facets, SimpleType } from './xsd-model';

export type ValueFault = { readonly code: string; readonly detail: string };

const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const ZONE = '(?:Z|[+-](?:(?:0[0-9]|1[0-3]):[0-5][0-9]|14:00))?';
const DATE = new RegExp(`^(-?(?:[1-9][0-9]{3,8}|0[0-9]{3}))-([0-9]{2})-([0-9]{2})${ZONE}$`);
const TIME = new RegExp(`^(?:(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](?:\\.[0-9]+)?|24:00:00(?:\\.0+)?)${ZONE}$`);

function isDate(value: string): boolean {
    const match = DATE.exec(value);
    if (!match || /^-?0000$/.test(match[1])) return false;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    const days = month === 2 && leap ? 29 : (DAYS[month - 1] ?? 0);
    return Number(match[3]) >= 1 && Number(match[3]) <= days;
}

const LEXICAL: Readonly<Record<Builtin, { readonly is: (value: string) => boolean; readonly what: string }>> = {
    string: { is: () => true, what: 'text' },
    anyURI: { is: () => true, what: 'an address' },
    decimal: { is: (value) => /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)$/.test(value), what: 'a number' },
    integer: { is: (value) => /^[+-]?[0-9]+$/.test(value), what: 'a whole number' },
    nonNegativeInteger: { is: (value) => /^(?:\+?[0-9]+|-0+)$/.test(value), what: 'a whole number that is not negative' },
    date: { is: isDate, what: 'a date written YYYY-MM-DD' },
    time: { is: (value) => TIME.test(value), what: 'a time written HH:MM:SS' },
};

type Digits = { readonly negative: boolean; readonly whole: string; readonly fraction: string };

function digitsOf(value: string): Digits {
    const [whole, fraction = ''] = value.replace(/^[+-]/, '').split('.');
    return { negative: value.startsWith('-'), whole: whole.replace(/^0+/, ''), fraction: fraction.replace(/0+$/, '') };
}

function compare(a: Digits, b: Digits): number {
    const scale = Math.max(a.fraction.length, b.fraction.length);
    const units = (one: Digits) => {
        const size = BigInt(`${one.whole}${one.fraction.padEnd(scale, '0')}` || '0');
        return one.negative ? -size : size;
    };
    const difference = units(a) - units(b);
    return difference < BigInt(0) ? -1 : difference > BigInt(0) ? 1 : 0;
}

/** More digits than any amount: compared by size alone, never turned into a number. */
const ENDLESS = 400;

function numberFault(value: string, facets: Facets): ValueFault | null {
    const number = digitsOf(value);
    const digits = number.whole.length + number.fraction.length;
    if (facets.totalDigits !== null && digits > facets.totalDigits) {
        return { code: 'SCHEMA_DIGITS', detail: `The number has ${digits} digits; at most ${facets.totalDigits} are allowed.` };
    }
    if (facets.fractionDigits !== null && number.fraction.length > facets.fractionDigits) {
        return { code: 'SCHEMA_DIGITS', detail: `${quote(value)} has ${number.fraction.length} digits after the point; at most ${facets.fractionDigits} are allowed.` };
    }
    const { minInclusive: low, maxInclusive: high } = facets;
    if (low === null && high === null) return null;
    const outside = digits > ENDLESS
        ? (number.negative ? low !== null : high !== null)
        : (low !== null && compare(number, digitsOf(low)) < 0) || (high !== null && compare(number, digitsOf(high)) > 0);
    return outside ? { code: 'SCHEMA_RANGE', detail: `${quote(value)} is outside the range ${low ?? '…'} to ${high ?? '…'}.` } : null;
}

const characters = (value: string) => {
    let count = value.length;
    for (let i = 0; i < value.length; i += 1) if ((value.charCodeAt(i) & 0xfc00) === 0xd800) count -= 1;
    return count;
};

function facetFault(value: string, type: SimpleType, facets: Facets): ValueFault | null {
    if (facets.enumeration && !facets.enumeration.has(value)) {
        const all = [...facets.enumeration];
        const list = all.length > 12 ? `one of ${all.length} listed values` : `one of: ${all.join(', ')}`;
        return { code: 'SCHEMA_LIST', detail: `${quote(value)} is not ${list}.` };
    }
    if (facets.maxLength !== null && value.length > facets.maxLength && characters(value) > facets.maxLength) {
        return { code: 'SCHEMA_TOO_LONG', detail: `The text has ${characters(value)} characters; at most ${facets.maxLength} are allowed.` };
    }
    if (facets.length !== null && characters(value) !== facets.length) {
        return { code: 'SCHEMA_LENGTH', detail: `The text has ${characters(value)} characters; it must have exactly ${facets.length}.` };
    }
    if (facets.pattern && !facets.pattern.test(value)) return { code: 'SCHEMA_PATTERN', detail: `${quote(value)} does not have the required form.` };
    const numeric = type.builtin === 'decimal' || type.builtin === 'integer' || type.builtin === 'nonNegativeInteger';
    return numeric ? numberFault(value, facets) : null;
}

/** Text keeps its spaces; every other type is read without the spaces around it, as XML Schema says. */
export function valueFault(text: string, type: SimpleType): ValueFault | null {
    const value = type.builtin === 'string' ? text : text.replace(/[ \t\n\r]+/g, ' ').replace(/^ | $/g, '');
    const lexical = LEXICAL[type.builtin];
    if (!lexical.is(value)) {
        return { code: 'SCHEMA_VALUE', detail: value === '' ? `The element is empty; it must hold ${lexical.what}.` : `${quote(value)} is not ${lexical.what}.` };
    }
    for (const facets of type.facets) {
        const fault = facetFault(value, type, facets);
        if (fault) return fault;
    }
    return null;
}
