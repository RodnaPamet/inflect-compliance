/**
 * What the SAF-T file says about the company itself and about a counterparty
 * beyond its ERP record (Inflect Business P19). Pure and client-safe: a form
 * checks what a person typed with the rules the server saves by.
 *
 * Every text arrives already cleaned of markup. A problem names the field,
 * never the value.
 */
import { SAFT_AREAS, SAFT_COUNTRIES } from './codes';
import { identifierProblem, isBulgarianCompanyNumber, SAFT_IDENTIFIER_KINDS, type SaftIdentifier, type SaftIdentifierKind } from './identification';
import { hasIllegalXmlCharacter } from './xml-writer';

export interface SaftAddress {
    readonly street: string | null;
    readonly number: string | null;
    readonly detail: string | null;
    readonly building: string | null;
    readonly city: string;
    readonly postalCode: string | null;
    /** A Bulgarian area, `BG-22`. */
    readonly region: string | null;
    readonly country: string;
}

export interface SaftContact {
    readonly firstName: string;
    readonly lastName: string;
    readonly telephone: string;
    readonly email: string;
}

/** 1 and 2 lead a group, 3 and 4 belong to one, 5 stands alone. */
export const SAFT_GROUP_POSITIONS = [1, 2, 3, 4, 5] as const;
export type SaftGroupPosition = (typeof SAFT_GROUP_POSITIONS)[number];

export type SaftParent =
    | { readonly place: 'BG'; readonly name: string; readonly companyNumber: string }
    | { readonly place: 'ABROAD'; readonly nameCyrillic: string; readonly nameLatin: string; readonly country: string };

export const SAFT_ACCOUNTING_BASES = ['A', 'P', 'BANK', 'INSURANCE'] as const;
export type SaftAccountingBasis = (typeof SAFT_ACCOUNTING_BASES)[number];

export interface SaftProfile {
    readonly companyName: string;
    readonly address: SaftAddress;
    readonly contact: SaftContact;
    readonly ibans: readonly string[];
    readonly groupPosition: SaftGroupPosition;
    readonly parents: readonly SaftParent[];
    readonly accountingBasis: SaftAccountingBasis;
}

export interface SaftPartyDetails {
    readonly address: SaftAddress;
    readonly identifier: SaftIdentifier;
    readonly related: boolean;
}

export interface FieldProblem {
    readonly field: string;
    readonly code: 'REQUIRED' | 'TOO_LONG' | 'NOT_VALID';
    readonly max?: number;
}

export const SAFT_IBANS_MAX = 50;
export const SAFT_PARENTS_MAX = 10;

export type Checked<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly problem: FieldProblem };

class Refused extends Error {
    constructor(readonly problem: FieldProblem) {
        super(problem.code);
    }
}

type Loose = Readonly<Record<string, unknown>>;

const asRecord = (value: unknown, field: string): Loose => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Refused({ field, code: 'REQUIRED' });
    return value as Loose;
};

function line(value: unknown, field: string, max: number): string | null {
    const v = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    if (v === '') return null;
    if ([...v].length > max) throw new Refused({ field, code: 'TOO_LONG', max });
    if (hasIllegalXmlCharacter(v)) throw new Refused({ field, code: 'NOT_VALID' });
    return v;
}

function required(value: unknown, field: string, max: number): string {
    const v = line(value, field, max);
    if (v === null) throw new Refused({ field, code: 'REQUIRED' });
    return v;
}

function matching(value: string, field: string, ok: boolean): string {
    if (!ok) throw new Refused({ field, code: 'NOT_VALID' });
    return value;
}

function addressOf(value: unknown, field: string): SaftAddress {
    const a = asRecord(value, field);
    const country = required(a.country, `${field}.country`, 2).toUpperCase();
    matching(country, `${field}.country`, SAFT_COUNTRIES.has(country));
    const region = line(a.region, `${field}.region`, 35);
    if (region !== null) matching(region, `${field}.region`, country === 'BG' && region in SAFT_AREAS);
    return {
        street: line(a.street, `${field}.street`, 70), number: line(a.number, `${field}.number`, 18), detail: line(a.detail, `${field}.detail`, 70),
        building: line(a.building, `${field}.building`, 35), city: required(a.city, `${field}.city`, 35),
        postalCode: line(a.postalCode, `${field}.postalCode`, 18), region, country,
    };
}

/** An address on one line, as a document prints it. The country only when it is not Bulgaria. */
export function saftAddressLine(a: SaftAddress): string {
    const street = [a.street, a.number].filter(Boolean).join(' ');
    const place = [a.postalCode, a.city].filter(Boolean).join(' ');
    return [street, a.building, a.detail, place, a.country === 'BG' ? null : a.country].filter(Boolean).join(', ');
}

export function normaliseSaftIban(value: string): string {
    return value.replace(/\s+/g, '').toUpperCase();
}

/** The shape and the ISO 13616 check digits. */
export function saftIbanValid(iban: string): boolean {
    if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
    if (iban.startsWith('BG') && iban.length !== 22) return false;
    let rest = 0;
    for (const ch of iban.slice(4) + iban.slice(0, 4)) {
        for (const d of /[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch) rest = (rest * 10 + Number(d)) % 97;
    }
    return rest === 1;
}

function parentOf(value: unknown, field: string): SaftParent {
    const p = asRecord(value, field);
    if (p.place === 'BG') {
        const companyNumber = required(p.companyNumber, `${field}.companyNumber`, 13);
        return { place: 'BG', name: required(p.name, `${field}.name`, 70), companyNumber: matching(companyNumber, `${field}.companyNumber`, isBulgarianCompanyNumber(companyNumber)) };
    }
    if (p.place !== 'ABROAD') throw new Refused({ field: `${field}.place`, code: 'NOT_VALID' });
    const country = required(p.country, `${field}.country`, 2).toUpperCase();
    return {
        place: 'ABROAD', nameCyrillic: required(p.nameCyrillic, `${field}.nameCyrillic`, 70), nameLatin: required(p.nameLatin, `${field}.nameLatin`, 70),
        country: matching(country, `${field}.country`, SAFT_COUNTRIES.has(country) && country !== 'BG'),
    };
}

function checked<T>(make: () => T): Checked<T> {
    try {
        return { ok: true, value: make() };
    } catch (e) {
        if (e instanceof Refused) return { ok: false, problem: e.problem };
        throw e;
    }
}

/** The company's details as they are stored, or the first field that is not right. */
export function checkSaftProfile(input: unknown): Checked<SaftProfile> {
    return checked(() => {
        const p = asRecord(input, 'profile');
        const contact = asRecord(p.contact, 'contact');
        const telephone = required(contact.telephone, 'contact.telephone', 18);
        const email = required(contact.email, 'contact.email', 70);
        const ibans = (Array.isArray(p.ibans) ? p.ibans : []).map((v) => (typeof v === 'string' ? normaliseSaftIban(v) : ''));
        if (ibans.length === 0) throw new Refused({ field: 'ibans', code: 'REQUIRED' });
        if (ibans.length > SAFT_IBANS_MAX) throw new Refused({ field: 'ibans', code: 'TOO_LONG', max: SAFT_IBANS_MAX });
        ibans.forEach((iban, i) => matching(iban, `ibans.${i}`, saftIbanValid(iban)));
        const groupPosition = SAFT_GROUP_POSITIONS.find((g) => g === p.groupPosition);
        if (groupPosition === undefined) throw new Refused({ field: 'groupPosition', code: 'NOT_VALID' });
        const parents = (Array.isArray(p.parents) ? p.parents : []).map((v, i) => parentOf(v, `parents.${i}`));
        // A company inside a group names who leads it; one that leads or stands alone names nobody.
        const owned = groupPosition === 3 || groupPosition === 4;
        if (owned && parents.length === 0) throw new Refused({ field: 'parents', code: 'REQUIRED' });
        if (!owned && parents.length > 0) throw new Refused({ field: 'parents', code: 'NOT_VALID' });
        if (parents.length > SAFT_PARENTS_MAX) throw new Refused({ field: 'parents', code: 'TOO_LONG', max: SAFT_PARENTS_MAX });
        const accountingBasis = SAFT_ACCOUNTING_BASES.find((b) => b === p.accountingBasis);
        if (accountingBasis === undefined) throw new Refused({ field: 'accountingBasis', code: 'NOT_VALID' });
        return {
            companyName: required(p.companyName, 'companyName', 70), address: addressOf(p.address, 'address'),
            contact: {
                firstName: required(contact.firstName, 'contact.firstName', 35), lastName: required(contact.lastName, 'contact.lastName', 70),
                telephone: matching(telephone, 'contact.telephone', /^\+?[0-9][0-9 ()/-]{4,16}$/.test(telephone)),
                email: matching(email, 'contact.email', /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)),
            },
            ibans: [...new Set(ibans)], groupPosition, parents, accountingBasis,
        };
    });
}

/** A counterparty's details as they are stored, or the first field that is not right. The country of its record decides which numbers fit. */
export function checkSaftParty(recordCountry: string, input: unknown): Checked<SaftPartyDetails> {
    return checked(() => {
        const p = asRecord(input, 'party');
        const stated = asRecord(p.identifier ?? { kind: 'FROM_RECORD' }, 'identifier');
        const kind = SAFT_IDENTIFIER_KINDS.find((k): k is SaftIdentifierKind => k === stated.kind);
        if (kind === undefined) throw new Refused({ field: 'identifier.kind', code: 'NOT_VALID' });
        const identifier: SaftIdentifier = { kind, value: line(stated.value, 'identifier.value', 33)?.toUpperCase() ?? null };
        const problem = identifierProblem(recordCountry, identifier);
        if (problem !== null) throw new Refused({ field: problem === 'COUNTRY' ? 'identifier.kind' : 'identifier.value', code: 'NOT_VALID' });
        return { address: addressOf(p.address, 'address'), identifier, related: p.related === true };
    });
}

/** What a page shows of an identifier: a personal number by its last four digits only. */
export function maskedIdentifier(identifier: SaftIdentifier): SaftIdentifier {
    return identifier.kind === 'PERSON_BG' && identifier.value !== null ? { kind: 'PERSON_BG', value: `******${identifier.value.slice(-4)}` } : identifier;
}
