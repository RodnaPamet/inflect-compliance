/**
 * НОИ's own code lists for annex 10 and for changes (Inflect Business P32.1).
 * Client-safe. Source: the workbook `Pril_1_Format_Kontrol_Nomecl_03_2024.xls`
 * НОИ publishes beside its schemas, sheets "Nomenclatures", "Pril9" and
 * "Pril10". A number here is never invented or renumbered.
 *
 * @module lib/erp/benefits/noi-codes
 */
import type { ApplicationForm } from './contract';

/** `NumberOfApplication` and `TypeOfBenefit`: one application asks for one benefit. */
export const FORM_CODES: Readonly<Record<ApplicationForm, { readonly application: number; readonly benefit: number }>> = {
    ANNEX_2: { application: 2, benefit: 1 },
    ANNEX_2A: { application: 9, benefit: 8 },
    ANNEX_3: { application: 3, benefit: 2 },
    ANNEX_4: { application: 4, benefit: 3 },
    ANNEX_5: { application: 5, benefit: 4 },
    ANNEX_5A: { application: 10, benefit: 9 },
    ANNEX_6: { application: 6, benefit: 5 },
    ANNEX_7: { application: 7, benefit: 6 },
    ANNEX_7A: { application: 11, benefit: 10 },
    ANNEX_8: { application: 8, benefit: 7 },
};
export const benefitOf = (form: ApplicationForm): number => FORM_CODES[form].benefit;

/** In what capacity somebody asks (`RequestEGNType`), with the benefits and the leaves it goes with. */
const CAPACITY: Readonly<Record<number, { readonly benefits: readonly number[]; readonly leaves: readonly number[] }>> = {
    1: { benefits: [1, 6, 7, 8], leaves: [1, 5] },
    2: { benefits: [1, 2, 3, 6, 7, 8], leaves: [3, 4, 6, 11] },
    3: { benefits: [1, 3, 4, 5, 6], leaves: [6, 12, 17, 18, 19, 20, 21, 22, 23, 24, 25] },
    4: { benefits: [1, 3, 4, 5, 6], leaves: [6, 12, 17, 18, 19, 20, 21, 22, 23, 24, 25] },
    7: { benefits: [1, 6], leaves: [7, 13] },
    12: { benefits: [3, 6], leaves: [7, 16] },
    8: { benefits: [1, 4, 6, 7, 8, 9], leaves: [12] },
    9: { benefits: [2, 4, 5, 6, 7, 9], leaves: [6, 9, 11, 14] },
    10: { benefits: [4, 6, 7, 9], leaves: [5, 8] },
    11: { benefits: [4, 6, 7, 9], leaves: [5, 10] },
    13: { benefits: [10], leaves: [26] },
    14: { benefits: [10], leaves: [26] },
};
export const CAPACITIES = [1, 2, 3, 4, 7, 12, 8, 9, 10, 11, 13, 14] as const;
export type Capacity = (typeof CAPACITIES)[number];

/** The provision of the Labour Code a leave rests on (`LeavePermissionReason`), with the benefits it goes with. */
const LEAVE: Readonly<Record<number, readonly number[]>> = {
    1: [1], 13: [1], 3: [2], 14: [2], 4: [3], 22: [3], 23: [3], 16: [3], 5: [6], 6: [6], 7: [6], 8: [4], 9: [5], 24: [5], 20: [5], 10: [4], 21: [5], 26: [10],
    11: [1, 4, 6], 25: [1, 4, 6], 17: [1, 4, 6], 18: [1, 6], 19: [4, 6], 12: [1, 4, 6],
};
export const LEAVE_REASONS = Object.keys(LEAVE).map(Number);

const FATHER = 2;
const ADOPTED_CAPACITIES: readonly Capacity[] = [9, 10, 11, 14];
/** Somebody a court or the social services placed the child with, and their spouse. */
const PLACED_WITH: readonly Capacity[] = [7, 12];
const NO_PARENT: readonly Capacity[] = [3, 4, 7, 8, 12];

export const capacitiesFor = (form: ApplicationForm): Capacity[] => CAPACITIES.filter((c) => CAPACITY[c].benefits.includes(benefitOf(form)));
export const leaveReasonsFor = (form: ApplicationForm, capacity: Capacity): number[] =>
    LEAVE_REASONS.filter((r) => LEAVE[r].includes(benefitOf(form)) && CAPACITY[capacity].leaves.includes(r));

/** Leave at a birth or an adoption, of up to 15 days, and leave for a child up to 8: НОИ asks for the days month by month. */
export const countsDays = (form: ApplicationForm): boolean => benefitOf(form) === 2 || benefitOf(form) === 10;
/** Six months of insured service instead of twelve, for leave from 1 August 2022 on. */
export const asksSixMonths = (form: ApplicationForm): boolean => benefitOf(form) === 2;
/** The day the child left the hospital: for a father's leave at a birth. */
export const asksDischarge = (form: ApplicationForm, capacity: Capacity): boolean => benefitOf(form) === 2 && capacity === FATHER;
/** The day the child was handed over and the day the court's decision came into force. */
export const asksAdoption = (form: ApplicationForm, capacity: Capacity): boolean =>
    ADOPTED_CAPACITIES.includes(capacity) || [4, 5, 9].includes(benefitOf(form));
/** A grandparent's or a guardian's may be an adopted child too; only the paper says so. */
export const mayBeAdopted = (form: ApplicationForm, capacity: Capacity): boolean =>
    asksAdoption(form, capacity) || ([3, 4, 8] as readonly number[]).includes(capacity);

// ─── Changes after a certificate ───────────────────────────────────────────

export const CHANGE_KINDS = [
    'INSURED_DIED', 'RELATIVE_DIED', 'CHILD_DIED', 'EMPLOYMENT_ENDED', 'PAID_LEAVE', 'LEAVE_ENDED', 'LEAVE_TAKEN', 'WORK_STARTED',
    'CHILD_GIVEN_FOR_ADOPTION', 'CHILD_IN_STATE_CARE', 'CHILD_IN_NURSERY', 'CHILD_IN_SCHOOL', 'ADOPTION_ENDED', 'CHILD_PLACED', 'CHILD_IN_PROGRAMME',
    'PARENTAL_RIGHTS_LOST', 'PARENTAL_RIGHTS_LIMITED', 'AGREED_BIRTH_LEAVE', 'AGREED_ADOPTION_LEAVE', 'AGREED_CHILDCARE_LEAVE', 'MOTHER_INSURANCE_ENDED',
    'GUARDIANSHIP_ENDED', 'PLACEMENT_ENDED', 'MARRIAGE_ENDED', 'NOT_ONE_HOUSEHOLD', 'OTHER', 'ACCOUNT_CHANGED',
] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];

interface FlagRule {
    /** The field of НОИ's file. */
    readonly tag: string;
    readonly benefits: readonly number[];
    readonly only?: readonly Capacity[];
    readonly never?: readonly Capacity[];
}
const ALL = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
/** Section II of annex 10, items 2 to 22: what a tick is called, and for whom it may be made. */
export const ANNEX_10_FLAGS: Readonly<Partial<Record<ChangeKind, FlagRule>>> = {
    CHILD_GIVEN_FOR_ADOPTION: { tag: 'A2ChildFlagAdopted', benefits: [1, 2, 3, 6, 7, 8, 10], never: PLACED_WITH },
    CHILD_IN_STATE_CARE: { tag: 'A2ChildFlagKindergardenFull', benefits: [1, 2, 3, 4, 5, 7, 8, 9, 10], never: PLACED_WITH },
    CHILD_IN_NURSERY: { tag: 'A2ChildFlagKindergarden', benefits: [6] },
    CHILD_IN_SCHOOL: { tag: 'A2ChildFlagKindergardenSchool', benefits: [4, 5] },
    ADOPTION_ENDED: { tag: 'A2ChildAdoptionStopped', benefits: [2, 4, 5, 6, 7, 9, 10], only: [3, 4, 8, 9, 10, 11, 14] },
    CHILD_PLACED: { tag: 'A2ChildFlagStepFamilyNot', benefits: ALL, never: PLACED_WITH },
    CHILD_IN_PROGRAMME: { tag: 'A2ChildFlagMotherhood', benefits: [1, 3, 4, 5, 6, 7, 8, 9, 10], never: PLACED_WITH },
    PARENTAL_RIGHTS_LOST: { tag: 'A2FlagMissingParentsRights', benefits: [1, 3, 4, 5, 6, 7, 8, 9, 10], never: NO_PARENT },
    PARENTAL_RIGHTS_LIMITED: { tag: 'A2FlagRestrictedParentsRights', benefits: [1, 3, 4, 5, 6, 7, 8, 9, 10], never: NO_PARENT },
    EMPLOYMENT_ENDED: { tag: 'FlagEmployedDuringLeaveEnd', benefits: ALL },
    WORK_STARTED: { tag: 'FlagEmployedDuringLeaveStart', benefits: [1, 2, 3, 4, 5] },
    AGREED_BIRTH_LEAVE: { tag: 'A2FlagAgreement1', benefits: [1, 8] },
    AGREED_ADOPTION_LEAVE: { tag: 'A2FlagAgreement2', benefits: [4, 9] },
    AGREED_CHILDCARE_LEAVE: { tag: 'A2FlagToOthersAgreementDuringLeave', benefits: [6, 7], only: [1, 10, 11] },
    MOTHER_INSURANCE_ENDED: { tag: 'A2FlagParentInsured', benefits: [3, 5, 6], only: [2, 3, 4, 9, 12] },
    GUARDIANSHIP_ENDED: { tag: 'A2FlagStepParent', benefits: [1, 4, 6, 7, 8, 9], only: [8] },
    PLACEMENT_ENDED: { tag: 'A2ChildFlagStepFamily', benefits: [1, 3, 6], only: PLACED_WITH },
    MARRIAGE_ENDED: { tag: 'A2FlagForMarritalStatus', benefits: [2] },
    NOT_ONE_HOUSEHOLD: { tag: 'A2FlagFather', benefits: [2], only: [FATHER] },
    LEAVE_ENDED: { tag: 'A2FlagLeaveForChild', benefits: [1, 2, 3, 4, 5, 6, 10] },
    LEAVE_TAKEN: { tag: 'A2FlagLeaveForChildWork', benefits: [7, 8, 9] },
};

/** The schema stops at 19 for the leave that ended, so a later provision cannot be stated in the file. */
const LAST_REASON_OF_A_CHANGE = 19;
/** Which leave somebody takes instead of working: чл. 163, ал. 1; чл. 164б, ал. 1 or ал. 5; чл. 164, ал. 1. */
export function leaveTakenReason(form: ApplicationForm, capacity: Capacity): number | null {
    if (form === 'ANNEX_2A') return 1;
    if (form === 'ANNEX_5A') return capacity === 11 ? 10 : 8;
    return form === 'ANNEX_8' ? 5 : null;
}

export type ChangeSubject =
    | { readonly annex: 'ANNEX_9'; readonly careOfRelative: boolean }
    | { readonly annex: 'ANNEX_10'; readonly form: ApplicationForm; readonly capacity: Capacity; readonly leaveReason: number | null };

/** What may change for this paper, in the order of the form. */
export function changeKindsFor(s: ChangeSubject): ChangeKind[] {
    if (s.annex === 'ANNEX_9') {
        return ['INSURED_DIED', 'EMPLOYMENT_ENDED', 'PAID_LEAVE', ...(s.careOfRelative ? (['RELATIVE_DIED'] as const) : []), 'OTHER', 'ACCOUNT_CHANGED'];
    }
    return CHANGE_KINDS.filter((kind) => {
        if (kind === 'CHILD_DIED' || kind === 'OTHER' || kind === 'ACCOUNT_CHANGED') return true;
        const rule = ANNEX_10_FLAGS[kind];
        if (!rule || !rule.benefits.includes(benefitOf(s.form)) || rule.never?.includes(s.capacity) || (rule.only && !rule.only.includes(s.capacity))) return false;
        return kind !== 'LEAVE_ENDED' || (s.leaveReason !== null && s.leaveReason <= LAST_REASON_OF_A_CHANGE);
    });
}

/** A death has a day of its own; every other change but the account counts from one day. */
export const DEATHS: readonly ChangeKind[] = ['INSURED_DIED', 'RELATIVE_DIED', 'CHILD_DIED'];
export const countsFrom = (annex: 'ANNEX_9' | 'ANNEX_10', kind: ChangeKind): boolean =>
    annex === 'ANNEX_9' ? kind === 'EMPLOYMENT_ENDED' || kind === 'OTHER' : !DEATHS.includes(kind) && kind !== 'ACCOUNT_CHANGED';
