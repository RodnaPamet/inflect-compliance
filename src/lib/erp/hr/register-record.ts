/**
 * The record a person files at НАП's portal for one employment event (Inflect
 * Business P22.2). Pure.
 *
 * It is Inflect's own prepared content, what the portal's form asks for, in
 * one fixed shape. НАП's own file is written from it once it is approved
 * (`lib/erp/official/nap-employment.ts`), and nothing is sent anywhere (U17).
 *
 * `/2` adds `facts`: what the file states and the record of `/1` did not. A
 * record prepared as `/1` stays one, so it is never outdated by this; no file
 * is written from it.
 *
 * It holds a personal identifier and a salary, so it is stored encrypted and
 * read only with `erp.payroll_view`.
 *
 * @module lib/erp/hr/register-record
 */
import { isValidPersonalIdentifier, type PersonalIdentifierKind } from './identifiers';
import { EMPLOYMENT_REGISTER_RULES, EMPLOYMENT_REGISTER_SINCE, type EmploymentEventKind, type RegisterFactKind } from './deadlines';
import type { HoursBasis } from './register-codes';
import type { SubmissionKind } from './submissions';

export const REGISTER_RECORD_FORMAT = 'inflect-etz-prepared/2';
export type RegisterRecordFormat = typeof REGISTER_RECORD_FORMAT | 'inflect-etz-prepared/1';

/** A name as the record's three fields take it. */
export interface PersonNames {
    readonly first: string;
    readonly middle: string | null;
    readonly family: string;
}

/** What the record of an end states, typed by a person. Null is "not recorded". */
export interface EndFacts {
    readonly reasonCode: string | null;
    /** Days of this year's paid leave used until the end. */
    readonly usedLeaveDays: number | null;
    /** `ггммдд`: time under this contract that counts as length of service, and time that does not. */
    readonly serviceTime: string | null;
    readonly otherTime: string | null;
    /** The days compensation under чл. 222, ал. 2 and ал. 3 КТ was paid. */
    readonly compensation222On: string | null;
    readonly compensation106On: string | null;
}

/** What a person types when a record is prepared. */
export interface RegisterDetails {
    /** Only for a name of other than two or three words. */
    readonly names: PersonNames | null;
    /** Whether a garnishment notice stands; null when nobody said. */
    readonly garnishment: boolean | null;
    readonly end: EndFacts | null;
    /** Why a correcting record is filed when no mistake was made. */
    readonly because: { readonly kind: RegisterFactKind; readonly on: string } | null;
}
export const NO_REGISTER_DETAILS: RegisterDetails = { names: null, garnishment: null, end: null, because: null };

/** The key fields of a record the register holds: what a deletion must name. */
export interface FiledKey {
    readonly identifierKind: PersonalIdentifierKind;
    readonly personalIdentifier: string;
    readonly names: PersonNames;
    readonly contractSignedOn: string;
    readonly basis: string;
    readonly changeSignedOn: string | null;
    readonly endedOn: string | null;
}

export interface RegisterFacts {
    readonly details: RegisterDetails;
    /** The first contract's day, whatever this record is about. */
    readonly contractSignedOn: string | null;
    /** The day work starts: the actual one once known. */
    readonly startOn: string | null;
    readonly basis: string | null;
    readonly activityCode: string | null;
    readonly workplaceCode: string | null;
    readonly hoursBasis: HoursBasis | null;
    /** The accepted record this one replaces; `UNKNOWN` when it was filed without these facts. */
    readonly filed: FiledKey | 'UNKNOWN' | null;
}

export interface RegisterRecordContract {
    readonly revision: number;
    readonly signedOn: string;
    readonly effectiveFrom: string;
    readonly positionTitle: string;
    readonly occupationCode: string;
    readonly contractBasis: 'INDEFINITE' | 'FIXED_TERM' | 'PROBATION';
    readonly termEndsOn: string | null;
    readonly workDays: readonly number[];
    readonly dailyMinutes: number;
    readonly annualLeaveDays: number;
    /** Decimal text. */
    readonly baseSalary: string;
    readonly salaryCurrency: string;
}

export interface RegisterRecord {
    readonly format: RegisterRecordFormat;
    readonly rules: typeof EMPLOYMENT_REGISTER_RULES;
    readonly recordKind: SubmissionKind;
    readonly eventKind: EmploymentEventKind;
    readonly employer: { readonly taxpayerId: string; readonly legalName: string };
    readonly person: { readonly statutoryName: string; readonly identifierKind: PersonalIdentifierKind; readonly personalIdentifier: string };
    readonly employmentNumber: string;
    readonly occurredOn: string;
    readonly effectiveOn: string;
    readonly contract: RegisterRecordContract | null;
    readonly terminationGround: string | null;
    /** The protocol of the record this one amends, ends, corrects or answers. */
    readonly answersProtocol: string | null;
    /** Absent from a `/1` record. */
    readonly facts?: RegisterFacts;
}

const wordsOf = (name: string): string[] => name.trim().split(/\s+/).filter(Boolean);

/** Typed parts stand for a name only when together they are that name. */
export function namesMatch(names: PersonNames, statutoryName: string): boolean {
    const parts = [names.first, names.middle ?? '', names.family];
    return names.first.trim() !== '' && names.family.trim() !== '' && wordsOf(parts.join(' ')).join(' ').toLowerCase() === wordsOf(statutoryName).join(' ').toLowerCase();
}

/** The given, the father's and the family name; or null when a person has to say which is which. */
export function personNamesOf(typed: PersonNames | null, statutoryName: string): PersonNames | null {
    if (typed) return namesMatch(typed, statutoryName) ? typed : null;
    const words = wordsOf(statutoryName);
    if (words.length === 3) return { first: words[0], middle: words[1], family: words[2] };
    return words.length === 2 ? { first: words[0], middle: null, family: words[1] } : null;
}

/** The key of a record as it would be filed; null while a part of it is not recorded. */
export function filedKeyOf(r: RegisterRecord): FiledKey | null {
    if (!r.facts?.contractSignedOn || !r.facts.basis) return null;
    const names = personNamesOf(r.facts.details.names, r.person.statutoryName);
    if (!names) return null;
    return {
        identifierKind: r.person.identifierKind, personalIdentifier: r.person.personalIdentifier, names,
        contractSignedOn: r.facts.contractSignedOn, basis: r.facts.basis,
        changeSignedOn: r.eventKind === 'AMENDMENT' ? (r.contract?.signedOn ?? null) : null,
        endedOn: r.eventKind === 'TERMINATION' ? r.effectiveOn : null,
    };
}

/** What is wrong with a prepared record, by code: never a value. */
export const REGISTER_RECORD_PROBLEMS = [
    'EMPLOYER_IDENTIFIER_INVALID',
    'EMPLOYER_NAME_MISSING',
    'PERSON_NAME_MISSING',
    'PERSONAL_IDENTIFIER_INVALID',
    'BEFORE_THE_REGISTER',
    'CONTRACT_MISSING',
    'OCCUPATION_CODE_INVALID',
    'SALARY_INVALID',
    'TERM_INVALID',
    'TERMINATION_GROUND_MISSING',
    'PRIOR_PROTOCOL_MISSING',
] as const;
export type RegisterRecordProblem = (typeof REGISTER_RECORD_PROBLEMS)[number];

/** Decimal text for an amount of money above zero, at most two decimals. */
export function isSalaryText(value: string): boolean {
    return /^(0|[1-9]\d{0,8})(\.\d{1,2})?$/.test(value) && /[1-9]/.test(value);
}

/** Every problem that stops a record from being approved, in a fixed order. */
export function registerRecordProblems(r: RegisterRecord): RegisterRecordProblem[] {
    const found = new Set<RegisterRecordProblem>();
    if (!/^\d{9}(\d{4})?$/.test(r.employer.taxpayerId)) found.add('EMPLOYER_IDENTIFIER_INVALID');
    if (r.employer.legalName.trim() === '') found.add('EMPLOYER_NAME_MISSING');
    if (r.person.statutoryName.trim() === '') found.add('PERSON_NAME_MISSING');
    if (!isValidPersonalIdentifier(r.person.identifierKind, r.person.personalIdentifier)) found.add('PERSONAL_IDENTIFIER_INVALID');
    if (r.occurredOn < EMPLOYMENT_REGISTER_SINCE) found.add('BEFORE_THE_REGISTER');
    if (r.eventKind === 'TERMINATION') {
        if (r.terminationGround === null) found.add('TERMINATION_GROUND_MISSING');
    } else if (r.contract === null) {
        found.add('CONTRACT_MISSING');
    } else {
        if (!/^\d{8}$/.test(r.contract.occupationCode)) found.add('OCCUPATION_CODE_INVALID');
        if (!isSalaryText(r.contract.baseSalary)) found.add('SALARY_INVALID');
        if ((r.contract.contractBasis === 'FIXED_TERM') !== (r.contract.termEndsOn !== null)) found.add('TERM_INVALID');
    }
    if ((r.eventKind !== 'HIRE' || r.recordKind !== 'INITIAL') && r.answersProtocol === null) found.add('PRIOR_PROTOCOL_MISSING');
    return REGISTER_RECORD_PROBLEMS.filter((p) => found.has(p));
}
