/**
 * The record a person files at НАП's portal for one employment event (Inflect
 * Business P22.2). Pure.
 *
 * It is Inflect's own prepared content (`inflect-etz-prepared/1`), what the
 * portal's form asks for, in one fixed shape. It is NOT НАП's electronic
 * format: nothing here is sent anywhere, and the service's format is checked
 * against НАП before any direct channel is built (U17).
 *
 * It holds a personal identifier and a salary, so it is stored encrypted and
 * read only with `erp.payroll_view`.
 *
 * @module lib/erp/hr/register-record
 */
import { isValidPersonalIdentifier, type PersonalIdentifierKind } from './identifiers';
import { EMPLOYMENT_REGISTER_RULES, EMPLOYMENT_REGISTER_SINCE, type EmploymentEventKind } from './deadlines';
import type { SubmissionKind } from './submissions';

export const REGISTER_RECORD_FORMAT = 'inflect-etz-prepared/1';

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
    readonly format: typeof REGISTER_RECORD_FORMAT;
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
