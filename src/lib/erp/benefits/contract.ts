/**
 * What ERP certifies to НОИ, and what it refuses by name (Inflect Business
 * P24.2). Client-safe.
 *
 * The employer certifies two kinds of paper: a sick note (annex 9) and an
 * application for a maternity or childcare benefit (annex 10). Everything
 * else НОИ's ordinance names is refused with its own reason, so nobody reads
 * silence as "done".
 *
 * @module lib/erp/benefits/contract
 */
import type { Capacity } from './noi-codes';

/** The rules this folder follows. Not yet read by an accountant. */
export const BENEFIT_RULES = { code: 'BG_NOI_BENEFITS_2026/1', review: 'NOT_REVIEWED' } as const;

export const DOCUMENT_KINDS = ['SICK_NOTE', 'BENEFIT_APPLICATION'] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export const DOCUMENT_STATUSES = ['RECORDED', 'ON_HOLD', 'ANNULLED', 'CANCELLED'] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

export const WITHDRAWAL_CODES = ['ISSUER_ANNULLED', 'REISSUED', 'RECORDED_IN_ERROR'] as const;
export type WithdrawalCode = (typeof WITHDRAWAL_CODES)[number];

export const ANNEXES = ['ANNEX_9', 'ANNEX_10'] as const;
export type Annex = (typeof ANNEXES)[number];

export const RECORD_CODES = ['PRESENT', 'CORRECT', 'DELETE'] as const;
export type RecordCode = (typeof RECORD_CODES)[number];

export const CERTIFICATE_STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'DISCARDED'] as const;
export type CertificateStatus = (typeof CERTIFICATE_STATUSES)[number];

export const CERTIFICATE_RESULTS = ['PENDING', 'ACCEPTED', 'RETURNED'] as const;
export type CertificateResult = (typeof CERTIFICATE_RESULTS)[number];

export const CERTIFICATE_DISCARD_CODES = ['PREPARED_IN_ERROR', 'SOURCE_CHANGED', 'NOT_SUBMITTED'] as const;
export type CertificateDiscardCode = (typeof CERTIFICATE_DISCARD_CODES)[number];

export const MANDATE_REVOCATION_CODES = ['EMPLOYER_WITHDREW', 'SIGNER_LEFT', 'REPLACED', 'RECORDED_IN_ERROR'] as const;
export type MandateRevocationCode = (typeof MANDATE_REVOCATION_CODES)[number];

/** Why somebody is away, as the note says it. */
export const SICK_REASONS = ['GENERAL_SICKNESS', 'WORK_ACCIDENT', 'OCCUPATIONAL_DISEASE', 'CARE_OF_RELATIVE', 'QUARANTINE'] as const;
export type SickReason = (typeof SICK_REASONS)[number];
/** On the note too, and not certified here. */
export const REFUSED_SICK_REASONS = ['MATERNITY', 'REASSIGNMENT'] as const;
export type RefusedSickReason = (typeof REFUSED_SICK_REASONS)[number];

/** Six months of insured service are asked for a general sickness, never for an accident at work or an occupational disease. */
export function needsSixMonths(reason: SickReason): boolean {
    return reason !== 'WORK_ACCIDENT' && reason !== 'OCCUPATIONAL_DISEASE';
}

/** The applications annex 10 certifies, by the annex the employee signs. */
export const APPLICATION_FORMS = [
    'ANNEX_2', 'ANNEX_2A', 'ANNEX_3', 'ANNEX_4', 'ANNEX_5', 'ANNEX_5A', 'ANNEX_6', 'ANNEX_7', 'ANNEX_7A', 'ANNEX_8',
] as const;
export type ApplicationForm = (typeof APPLICATION_FORMS)[number];

/** A leave not used, or given up: there is no order that granted it. */
export function needsLeaveOrder(form: ApplicationForm): boolean {
    return form !== 'ANNEX_2A' && form !== 'ANNEX_5A' && form !== 'ANNEX_8';
}

/** Annexes the ordinance names that ERP does not prepare. */
export const REFUSED_FORMS = [
    'ANNEX_1', 'ANNEX_11', 'ANNEX_12', 'ANNEX_13', 'ANNEX_14', 'ANNEX_15', 'ANNEX_16', 'ANNEX_17', 'ANNEX_18', 'ANNEX_19', 'ANNEX_20',
] as const;
export type RefusedForm = (typeof REFUSED_FORMS)[number];

export type RefusalReason =
    | 'ERP_BENEFIT_MATERNITY_NOT_OFFERED'
    | 'ERP_BENEFIT_REASSIGNMENT_NOT_OFFERED'
    | 'ERP_BENEFIT_SELF_INSURED_NOT_OFFERED'
    | 'ERP_BENEFIT_ANNEX_NOT_OFFERED';

/** Which refusal a reason or an annex meets; null when ERP certifies it. */
export function refusalOf(asked: SickReason | RefusedSickReason | ApplicationForm | RefusedForm): RefusalReason | null {
    if (asked === 'MATERNITY') return 'ERP_BENEFIT_MATERNITY_NOT_OFFERED';
    if (asked === 'REASSIGNMENT') return 'ERP_BENEFIT_REASSIGNMENT_NOT_OFFERED';
    if (asked === 'ANNEX_11') return 'ERP_BENEFIT_SELF_INSURED_NOT_OFFERED';
    return (REFUSED_FORMS as readonly string[]).includes(asked) ? 'ERP_BENEFIT_ANNEX_NOT_OFFERED' : null;
}

/** A sick note's number: a Latin capital E, the year and seven digits. */
export const SICK_NOTE_NUMBER = /^E20\d{2}\d{7}$/;

/** A number as typed: no spaces, and the Cyrillic Е people type read as the Latin one the note prints. */
export function normalizeNoteNumber(value: string): string {
    return value.replace(/\s+/g, '').toUpperCase().replace(/^\u0415/, 'E');
}

export type Continuation = 'FIRST' | 'CONTINUATION';

/** A sick note as the paper says it. */
export interface SickNoteDetails {
    readonly form: 'SICK_NOTE';
    readonly number: string;
    readonly reason: SickReason;
    readonly issuedOn: string;
    readonly leaveFrom: string;
    readonly leaveTo: string;
    /** What the note says about itself, never worked out from the dates. */
    readonly continuation: Continuation;
    /** The number of the note it says it continues. */
    readonly continuesNumber: string | null;
    /** The employer's own log number for the paper. */
    readonly logNumber: string;
}

export interface ParentDetails {
    readonly fullName: string;
    readonly identifier: string | null;
}

export interface ChildDetails {
    readonly fullName: string;
    readonly bornOn: string;
    readonly identifier: string | null;
    /** What the birth certificate says: НОИ reads it for a child with no ЕГН. */
    readonly birthCertificate: { readonly number: string; readonly issuedOn: string | null } | null;
    readonly mother: ParentDetails | null;
    readonly father: ParentDetails | null;
}

/** An application for a maternity or childcare benefit, as signed. */
export interface ApplicationDetails {
    readonly form: ApplicationForm;
    /** Mother, father, adopter or guardian, by НОИ's number; null on a paper recorded before ERP asked for it. */
    readonly capacity: Capacity | null;
    /** The provision of the Labour Code that granted the leave, by НОИ's number. */
    readonly leaveReason: number | null;
    /** The day the benefit is asked from: НОИ wants it to be the first day of the leave. */
    readonly leaveFrom: string;
    readonly leaveTo: string;
    readonly leaveOrder: { readonly number: string; readonly signedOn: string } | null;
    /** One, or each of those born together. */
    readonly children: readonly ChildDetails[];
    /** The day the child left the hospital. */
    readonly dischargedOn: string | null;
    readonly adoption: { readonly handedOverOn: string; readonly courtOn: string } | null;
    readonly logNumber: string;
}

/** An application as it was recorded before P32, in words instead of НОИ's numbers. */
interface UncodedApplication {
    readonly form: ApplicationForm;
    readonly startsOn: string;
    readonly leaveTo: string;
    readonly leaveOrder: ApplicationDetails['leaveOrder'];
    readonly child: { readonly fullName: string; readonly bornOn: string; readonly identifier: string | null; readonly birthCertificate: string };
    readonly logNumber: string;
}

/** What is stored of a document. An application recorded in words comes back without its numbers, so somebody states them. */
export function documentDetailsOf(stored: unknown): DocumentDetails {
    if (!('child' in (stored as object))) return stored as DocumentDetails;
    const { form, startsOn, leaveTo, leaveOrder, child, logNumber } = stored as UncodedApplication;
    const { birthCertificate, ...who } = child;
    return {
        form, capacity: null, leaveReason: null, leaveFrom: startsOn, leaveTo, leaveOrder, logNumber, dischargedOn: null, adoption: null,
        children: [{ ...who, birthCertificate: { number: birthCertificate, issuedOn: null }, mother: null, father: null }],
    };
}

export type DocumentDetails = SickNoteDetails | ApplicationDetails;

export const isSickNote = (d: DocumentDetails): d is SickNoteDetails => d.form === 'SICK_NOTE';
export const kindOf = (d: DocumentDetails): DocumentKind => (isSickNote(d) ? 'SICK_NOTE' : 'BENEFIT_APPLICATION');
export const annexOf = (kind: DocumentKind): Annex => (kind === 'SICK_NOTE' ? 'ANNEX_9' : 'ANNEX_10');

/** The first day the paper is about. */
export const leaveStartOf = (d: DocumentDetails): string => d.leaveFrom;

/** What makes a document one of its own: the note's number, or the application and its first day. */
export function documentNumberOf(d: DocumentDetails): string {
    return isSickNote(d) ? d.number : `${d.form}:${d.leaveFrom}`;
}

/** `MET`, `NOT_MET`, or `NOT_REQUIRED` (an accident at work, or somebody under 18). */
export type ServiceState = 'MET' | 'NOT_MET' | 'NOT_REQUIRED';

/** What somebody read in the person's papers about earlier insured service. ERP never works it out. */
export interface ServiceStatement {
    readonly sixMonths: ServiceState;
    readonly sixMonthsReachedOn: string | null;
    readonly twelveMonths: ServiceState;
    readonly twelveMonthsReachedOn: string | null;
    readonly evidenceReference: string;
}

/** What a person declared for benefits: where they live, and the account they named to НОИ. */
export interface BenefitDetails {
    readonly address: string;
    readonly postcode: string;
    /** The town or village; empty on a record from before НОИ's file needed it. */
    readonly city: string;
    readonly municipality: string;
    readonly district: string;
    readonly phone: string | null;
    readonly contactEmail: string | null;
    /** "Код за вид осигурен", as declaration 1 carries it. */
    readonly insuredCode: string;
    readonly account: BenefitAccount | null;
}
export interface BenefitAccount {
    readonly iban: string;
    readonly bic: string;
    readonly bank: string;
    readonly declaredOn: string;
    /** НОИ already holds it from before ERP: it is not filed a second time. */
    readonly filedBeforeOn: string | null;
}
