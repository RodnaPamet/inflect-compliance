/**
 * Who a counterparty is in the SAF-T file (Inflect Business P19). Pure and
 * client-safe.
 *
 * Every ID starts with two digits that say what kind of number follows. The
 * number is checked before it is used, because a file with one bad ID is
 * refused whole. An ЕГН is checked here and must never be logged or put in a
 * finding: a finding names the record, not the number.
 */
import { isOtherMemberStateVat, vatPrefixOfCountry } from '../vat/ruleset';
import { SAFT_COUNTRIES, SAFT_EU_COUNTRIES } from './codes';
import { companyDigits } from './file-names';

/** How a person said the counterparty is identified, when its record is not enough. */
export const SAFT_IDENTIFIER_KINDS = ['FROM_RECORD', 'COMPANY_BG', 'VAT_EU', 'NUMBER_ABROAD', 'PERSON_BG', 'OWN_CODE', 'NRA_NUMBER'] as const;
export type SaftIdentifierKind = (typeof SAFT_IDENTIFIER_KINDS)[number];

export interface SaftIdentifier {
    readonly kind: SaftIdentifierKind;
    /** Absent for `FROM_RECORD` and `OWN_CODE`. */
    readonly value: string | null;
}

function weighted(digits: string, weights: readonly number[]): number {
    return weights.reduce((sum, w, i) => sum + w * Number(digits[i]), 0);
}

/** The check digits of a ЕИК/БУЛСТАТ of 9 or 13 digits. */
export function isBulgarianCompanyNumber(value: string): boolean {
    if (!/^\d{9}(\d{4})?$/.test(value)) return false;
    let check = weighted(value, [1, 2, 3, 4, 5, 6, 7, 8]) % 11;
    if (check === 10) check = (weighted(value, [3, 4, 5, 6, 7, 8, 9, 10]) % 11) % 10;
    if (check !== Number(value[8])) return false;
    if (value.length === 9) return true;
    const tail = value.slice(8, 12);
    let branch = weighted(tail, [2, 7, 3, 5]) % 11;
    if (branch === 10) branch = (weighted(tail, [4, 9, 5, 7]) % 11) % 10;
    return branch === Number(value[12]);
}

/** The check digit of an ЕГН. The day it encodes is not questioned: only the digit is certain. */
export function isBulgarianPersonNumber(value: string): boolean {
    return /^\d{10}$/.test(value) && (weighted(value, [2, 4, 8, 5, 10, 9, 7, 3, 6]) % 11) % 10 === Number(value[9]);
}

/** The check digit of a personal number of a foreigner (ЛНЧ). */
export function isBulgarianForeignerNumber(value: string): boolean {
    return /^\d{10}$/.test(value) && weighted(value, [21, 19, 17, 13, 11, 9, 7, 3, 1]) % 10 === Number(value[9]);
}

const OWN_CODE = /^[A-Z0-9][A-Z0-9-]{0,29}$/;

/** Our own number for a counterparty: which list it is on, then its number there. */
export function ownPartyCode(partyKind: 'CUSTOMER' | 'SUPPLIER', partyNumber: number): string {
    return `${partyKind === 'CUSTOMER' ? 'C' : 'S'}${partyNumber}`;
}

export interface SaftPartyFacts {
    readonly partyKind: 'CUSTOMER' | 'SUPPLIER';
    readonly partyNumber: number;
    /** A private person, not a trader. */
    readonly isPerson: boolean;
    readonly countryCode: string;
    /** Registrations in force at the period's end, numbers without a country prefix. */
    readonly vatNumbers: ReadonlyArray<{ readonly countryCode: string; readonly number: string }>;
    readonly companyNumbers: ReadonlyArray<{ readonly countryCode: string; readonly number: string }>;
    readonly identifier: SaftIdentifier | null;
}

export type SaftIdOutcome =
    | { readonly ok: true; readonly id: string; readonly registrationNumber: string }
    | { readonly ok: false; readonly code: 'PARTY_COUNTRY_UNKNOWN' | 'PARTY_NUMBER_INVALID' | 'PARTY_NUMBER_MISSING' };

const made = (prefix: string, rest: string, registrationNumber = rest): SaftIdOutcome =>
    (prefix + rest).length <= 35 ? { ok: true, id: prefix + rest, registrationNumber } : { ok: false, code: 'PARTY_NUMBER_INVALID' };
const refused = (code: 'PARTY_COUNTRY_UNKNOWN' | 'PARTY_NUMBER_INVALID' | 'PARTY_NUMBER_MISSING'): SaftIdOutcome => ({ ok: false, code });

const compact = (value: string): string => value.toUpperCase().replace(/[\s.-]/g, '');

/** Whether a stated identifier can be used for this country at all. Asked when it is saved. */
export function identifierProblem(countryCode: string, identifier: SaftIdentifier): 'COUNTRY' | 'VALUE' | null {
    const value = identifier.value === null ? '' : compact(identifier.value);
    switch (identifier.kind) {
        case 'FROM_RECORD':
        case 'OWN_CODE':
            return identifier.value === null ? null : 'VALUE';
        case 'COMPANY_BG':
            return countryCode !== 'BG' ? 'COUNTRY' : isBulgarianCompanyNumber(value) ? null : 'VALUE';
        case 'PERSON_BG':
            return isBulgarianPersonNumber(value) || isBulgarianForeignerNumber(value) ? null : 'VALUE';
        case 'VAT_EU':
            return !SAFT_EU_COUNTRIES.has(countryCode) ? 'COUNTRY' : isOtherMemberStateVat(vatPrefixOfCountry(countryCode) + withoutPrefix(value, countryCode)) ? null : 'VALUE';
        case 'NUMBER_ABROAD':
            return countryCode === 'BG' || SAFT_EU_COUNTRIES.has(countryCode) ? 'COUNTRY' : /^[A-Z0-9/]{2,31}$/.test(value) ? null : 'VALUE';
        case 'NRA_NUMBER':
            return /^307\d{7}$/.test(value) ? null : 'VALUE';
    }
}

/** The ID of the filer itself, wherever a transaction has no counterparty. */
export function ownSaftId(taxpayerId: string): string {
    return `10${companyDigits(taxpayerId)}`;
}

/**
 * The ID of a counterparty. What a person stated comes first, then the VAT
 * number of the country it is established in, then its company number, and
 * our own number for it only when there is nothing better.
 */
export function saftPartyId(party: SaftPartyFacts): SaftIdOutcome {
    const country = party.countryCode;
    if (!SAFT_COUNTRIES.has(country)) return refused('PARTY_COUNTRY_UNKNOWN');
    const own = ownPartyCode(party.partyKind, party.partyNumber);
    const stated = party.identifier;
    if (stated && stated.kind !== 'FROM_RECORD') {
        if (identifierProblem(country, stated) !== null) return refused('PARTY_NUMBER_INVALID');
        const value = compact(stated.value ?? '');
        switch (stated.kind) {
            case 'COMPANY_BG': return made('10', value);
            case 'PERSON_BG': return made('13', value);
            case 'VAT_EU': return made('11', vatPrefixOfCountry(country) + withoutPrefix(value, country));
            case 'NUMBER_ABROAD': return made('12', country + value);
            case 'NRA_NUMBER': return made('16', value);
            case 'OWN_CODE': return ownId(country, own);
        }
    }
    const vat = party.vatNumbers.find((r) => r.countryCode === country);
    const company = party.companyNumbers.find((r) => r.countryCode === country);
    if (country === 'BG') {
        // A VAT number of a Bulgarian company is its ЕИК; a sole trader's or a doctor's may be an ЕГН.
        for (const number of [company?.number, vat?.number]) {
            if (!number) continue;
            const digits = compact(number).replace(/^BG/, '');
            if (isBulgarianCompanyNumber(digits)) return made('10', digits);
            if (isBulgarianPersonNumber(digits) || isBulgarianForeignerNumber(digits)) return made('13', digits);
            if (/^307\d{7}$/.test(digits)) return made('16', digits);
            return refused('PARTY_NUMBER_INVALID');
        }
        // A company always has a ЕИК, so its absence is a gap in the record; a private person may keep theirs.
        return party.isPerson ? ownId(country, own) : refused('PARTY_NUMBER_MISSING');
    }
    if (SAFT_EU_COUNTRIES.has(country)) {
        if (!vat) return ownId(country, own);
        const number = vatPrefixOfCountry(country) + withoutPrefix(compact(vat.number), country);
        return isOtherMemberStateVat(number) ? made('11', number) : refused('PARTY_NUMBER_INVALID');
    }
    const number = vat ?? company;
    return number ? made('12', country + compact(number.number)) : ownId(country, own);
}

/** The number alone. A French number may itself begin with letters, so a prefix is cut only from a value that is not a number without it. */
function withoutPrefix(value: string, country: string): string {
    const prefix = vatPrefixOfCountry(country);
    if (isOtherMemberStateVat(prefix + value)) return value;
    return value.startsWith(prefix) || value.startsWith(country) ? value.slice(2) : value;
}

function ownId(country: string, own: string): SaftIdOutcome {
    if (!OWN_CODE.test(own)) return refused('PARTY_NUMBER_INVALID');
    return country === 'BG' ? made('15', own) : made('14', country + own, own);
}

/** The two IDs of a transaction or a line: `0` stands for the side that has none, and both are ours when neither has. */
export function saftPartyPair(own: string, customerId: string | null, supplierId: string | null): { customerId: string; supplierId: string } {
    if (customerId === null && supplierId === null) return { customerId: own, supplierId: own };
    // A line that names both is a line of several parties, which the format writes with our own ID.
    if (customerId !== null && supplierId !== null) return { customerId: own, supplierId: own };
    return { customerId: customerId ?? '0', supplierId: supplierId ?? '0' };
}
