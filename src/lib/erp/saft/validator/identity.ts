/**
 * The numbers that name a taxpayer, a counterparty and a bank account.
 *
 * НАП publishes the prefixes and what follows them, so a wrong form is an
 * error. Check digits are public arithmetic but no published rule of the format
 * asks for them, so a number that fails one is a doubt, never an error.
 */
import { AREA_CODES, COUNTRY_CODES, IBAN_LENGTHS } from './code-lists.generated';

export type NumberFault = { readonly severity: 'ERROR' | 'WARNING'; readonly code: string; readonly detail: string };

export const COUNTRIES: ReadonlySet<string> = new Set(COUNTRY_CODES.split(' '));
export const AREAS: ReadonlySet<string> = new Set(AREA_CODES.split(' '));
/** The Union but Bulgaria, as VIES writes it: Greece is EL, Northern Ireland XI. */
const VIES = new Set('AT BE CY CZ DE DK EE EL ES FI FR HR HU IE IT LT LU LV MT NL PL PT RO SE SI SK XI'.split(' '));
const IBAN_LENGTH = new Map(IBAN_LENGTHS.split(' ').map((one) => [one.slice(0, 2), Number(one.slice(2))]));

const weighted = (digits: string, weights: readonly number[]) =>
    weights.reduce((sum, weight, i) => sum + weight * Number(digits[i]), 0);

function elevenCheck(digits: string, first: readonly number[], second: readonly number[]): number {
    const one = weighted(digits, first) % 11;
    return one < 10 ? one : (weighted(digits, second) % 11) % 10;
}

/** The check digits of an ЕИК: nine digits, or thirteen for a branch. */
export function isEik(value: string): boolean {
    if (!/^(?:[0-9]{9}|[0-9]{13})$/.test(value)) return false;
    if (elevenCheck(value, [1, 2, 3, 4, 5, 6, 7, 8], [3, 4, 5, 6, 7, 8, 9, 10]) !== Number(value[8])) return false;
    return value.length === 9 || elevenCheck(value.slice(8), [2, 7, 3, 5], [4, 9, 5, 7]) === Number(value[12]);
}

/** An ЕГН, or the ten-digit number of a foreigner living in Bulgaria. */
export function isPersonalNumber(value: string): boolean {
    if (!/^[0-9]{10}$/.test(value)) return false;
    const last = Number(value[9]);
    return (weighted(value, [2, 4, 8, 5, 10, 9, 7, 3, 6]) % 11) % 10 === last || weighted(value, [21, 19, 17, 13, 11, 9, 7, 3, 1]) % 10 === last;
}

const wrong = (detail: string): NumberFault => ({ severity: 'ERROR', code: 'PARTY_ID_FORM', detail });

/** What is wrong with a counterparty's ID, or null. The details never quote it. */
export function partyIdFault(id: string): NumberFault | null {
    const rest = id.slice(2);
    const country = rest.slice(0, 2);
    const number = rest.slice(2);
    switch (id.slice(0, 2)) {
        case '10':
            if (rest.startsWith('BG')) return wrong('After 10 comes the ЕИК alone, without BG.');
            if (/^[0-9]{10}$/.test(rest)) {
                return { severity: 'WARNING', code: 'DOUBT_PARTY_ID_PERSON', detail: 'After 10 come ten digits, the length of a personal number. A private person takes the prefix 13.' };
            }
            if (!/^(?:[0-9]{9}|[0-9]{13})$/.test(rest)) return wrong('After 10 comes an ЕИК of 9 or 13 digits.');
            return isEik(rest) ? null : { severity: 'WARNING', code: 'DOUBT_EIK_CHECK_DIGIT', detail: 'The check digit of the ЕИК after the prefix 10 is wrong.' };
        case '11':
            if (country === 'GR') return wrong('Greece is written EL in a VAT number.');
            if (!VIES.has(country)) return wrong('After 11 comes the country code of another Member State and its VAT number.');
            return /^[A-Z0-9+*]{2,}$/.test(number) ? null : wrong('After 11 and the country comes a VAT number.');
        case '12':
            if (!COUNTRIES.has(country) || country === 'BG' || (VIES.has(country) && country !== 'XI')) {
                return wrong('After 12 comes the code of a country outside the European Union and an official number there.');
            }
            return number.trim() === '' ? wrong('After 12 and the country comes an official number.') : null;
        case '13':
            if (!/^[0-9]{10}$/.test(rest)) return wrong('After 13 comes a personal number of ten digits.');
            return isPersonalNumber(rest) ? null : { severity: 'WARNING', code: 'DOUBT_PERSONAL_NUMBER_CHECK_DIGIT', detail: 'The check digit of the personal number after the prefix 13 is wrong.' };
        case '14':
            if (!COUNTRIES.has(country) || country === 'BG') return wrong('After 14 comes the code of a foreign country and your own code for the party.');
            return number.trim() === '' ? wrong('After 14 and the country comes your own code for the party.') : null;
        case '15':
            return rest.trim() === '' ? wrong('After 15 comes your own code for the party.') : null;
        case '16':
            return /^307[0-9]+$/.test(rest) ? null : wrong('After 16 comes a service number of the National Revenue Agency; it starts with 307.');
        default:
            return wrong('The ID does not start with one of the prefixes 10 to 16.');
    }
}

export function ibanFault(iban: string): NumberFault | null {
    const length = IBAN_LENGTH.get(iban.slice(0, 2));
    if (length === undefined) return { severity: 'ERROR', code: 'CODE_IBAN', detail: 'The IBAN starts with a country that is not in the list of IBAN forms.' };
    if (iban.length !== length || !/^[A-Z]{2}[0-9]{2}[A-Z0-9]+$/.test(iban)) {
        return { severity: 'ERROR', code: 'CODE_IBAN', detail: `An IBAN of ${iban.slice(0, 2)} has ${length} letters and digits, without spaces.` };
    }
    let remainder = 0;
    for (const character of `${iban.slice(4)}${iban.slice(0, 4)}`) {
        for (const digit of parseInt(character, 36).toString()) remainder = (remainder * 10 + Number(digit)) % 97;
    }
    return remainder === 1 ? null : { severity: 'WARNING', code: 'DOUBT_IBAN_CHECK_DIGITS', detail: 'The check digits of the IBAN are wrong.' };
}
