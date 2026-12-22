/**
 * What the employment screens share (Inflect Business P22.1/P22.2): the badge
 * of every server status, the API paths, and the words a person types turned
 * into what the API takes. Pure and client-safe.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import { REGISTER_RECORD_PROBLEMS, type RegisterRecordProblem } from '@/lib/erp/hr/register-record';
import { SUBMISSION_CANCEL_CODES, type SubmissionStatus } from '@/lib/erp/hr/submissions';
import type { DeadlineState, EmploymentEventView, EmploymentStatus, EventStatus, SubmissionStep, SubmissionView, TerminationGround } from '@/lib/erp/hr/wire';

type SubmissionCancelCode = (typeof SUBMISSION_CANCEL_CODES)[number];

export const EMPLOYMENT_STATUS_VARIANT: Readonly<Record<EmploymentStatus, StatusBadgeVariant>> = {
    PREPARING: 'warning',
    READY_TO_START: 'info',
    ACTIVE: 'success',
    ENDED: 'neutral',
    CANCELLED: 'neutral',
};

export const EVENT_STATUS_VARIANT: Readonly<Record<EventStatus, StatusBadgeVariant>> = {
    OPEN: 'warning',
    REGISTERED: 'success',
    CANCELLED: 'neutral',
};

export const DEADLINE_VARIANT: Readonly<Record<DeadlineState, StatusBadgeVariant>> = {
    ON_TIME: 'neutral',
    DUE_SOON: 'warning',
    LATE: 'error',
};

export const SUBMISSION_STATUS_VARIANT: Readonly<Record<SubmissionStatus, StatusBadgeVariant>> = {
    DRAFT: 'neutral',
    VALIDATED: 'info',
    APPROVED: 'info',
    READY: 'info',
    DISPATCHING: 'info',
    RECEIVED: 'warning',
    AWAITING_EVIDENCE: 'warning',
    UNKNOWN: 'warning',
    ACCEPTED: 'success',
    REJECTED: 'error',
    CANCELLED: 'neutral',
};

export const TERMINATION_GROUND_VALUES = [
    'MUTUAL_AGREEMENT',
    'EMPLOYEE_NOTICE',
    'EMPLOYER_NOTICE',
    'TERM_EXPIRED',
    'PROBATION_ENDED',
    'DISCIPLINARY',
    'OTHER_STATUTORY',
] as const satisfies readonly TerminationGround[];

/** A step of a record as a button: approving is a step here, though it has a route and a key of its own. */
export type RecordAct = SubmissionStep | 'APPROVE';

/** The order the acts are offered in: what moves the record on first, giving it up last. */
export const RECORD_ACTS: readonly RecordAct[] = [
    'VALIDATE',
    'APPROVE',
    'HAND_OFF',
    'RECEIPT',
    'ACCEPTED',
    'REJECTED',
    'AWAIT_EVIDENCE',
    'EMPLOYEE_COPY',
    'UNKNOWN',
    'CANCEL',
];

/**
 * The acts to offer on a record: exactly the server's `can`, less the
 * hand-off while hand-offs are paused.
 */
export function offeredActs(submission: SubmissionView, handoffOpen: boolean): RecordAct[] {
    return RECORD_ACTS.filter((act) => submission.can[act] && (act !== 'HAND_OFF' || handoffOpen));
}

/** The latest record of an event, or null before the first. */
export function latestSubmission(event: EmploymentEventView): SubmissionView | null {
    return event.submissions.reduce<SubmissionView | null>((best, s) => (best === null || s.attempt > best.attempt ? s : best), null);
}

/** Why no record may be prepared, for the codes this page has words for. */
const PREPARE_REFUSALS = ['RECORD_UNDER_WAY', 'EVENT_CANCELLED', 'ESCALATION_REQUIRED', 'HIRE_NOT_REGISTERED', 'STATUTORY_RECORD_MISSING'] as const;
export function prepareRefusalKey(code: string): string {
    const bare = code.replace(/^ERP_HR_/, '');
    return (PREPARE_REFUSALS as readonly string[]).includes(bare) ? bare : 'OTHER';
}

/** The problems a check of the record found; codes only, never a value. */
export function recordProblemsOf(details: Readonly<Record<string, unknown>> | null): RegisterRecordProblem[] {
    const found = Array.isArray(details?.problems) ? (details.problems as unknown[]) : [];
    return REGISTER_RECORD_PROBLEMS.filter((code) => found.includes(code));
}

/**
 * Why a record may be given up. One handed over may have been filed, so giving
 * it up says it never reached the register; one never handed over cannot say
 * the portal lost it.
 */
export function cancelCodesFor(submission: SubmissionView): SubmissionCancelCode[] {
    const afterHandOff: readonly SubmissionCancelCode[] = ['NOT_SENT', 'NOT_RECEIVED_BY_PORTAL'];
    return SUBMISSION_CANCEL_CODES.filter((code) => (submission.handedOffAt ? afterHandOff.includes(code) : code !== 'NOT_RECEIVED_BY_PORTAL'));
}

/** The register services an authority must cover for a hand-off. */
export const EMPLOYMENT_REGISTER_SERVICE = 'EMPLOYMENT_REGISTER';

/** What the page reads of the authorities ERP keeps for НАП. */
export interface AuthorityWire {
    readonly id: string;
    readonly representativeRef: string;
    readonly services: string[];
    readonly validTo: string | null;
    readonly state: string;
}

/** What the page reads of the workspace's books. */
export interface BookWire {
    readonly id: string;
    readonly code: string;
    readonly entityLabel: string;
}

export const HR_LIST_PAGE_SIZE = 50;

export const employmentPath = (id: string) => `/erp/hr/employments/${id}`;

/** ISO week days, 1 (Monday) to 7. */
export const WEEK_DAYS = [1, 2, 3, 4, 5, 6, 7] as const;

/** `540` as `09:00`. */
export function timeOfMinute(minute: number): string {
    return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
}

/** `09:00` as `540`, or null when it is no time of day. */
export function minuteOfTime(value: string): number | null {
    const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Minutes a day as hours a person reads: `480` as `8`, `450` as `7.5`. */
export function hoursOfMinutes(minutes: number): string {
    return String(Math.round((minutes / 60) * 100) / 100);
}

/** Hours typed with a point or a comma, as whole minutes; null when they are no hours of a day. */
export function minutesOfHours(value: string): number | null {
    const text = value.trim().replace(',', '.');
    if (!/^\d{1,2}(\.\d{1,2})?$/.test(text)) return null;
    const minutes = Math.round(Number(text) * 60);
    return minutes > 0 && minutes <= 24 * 60 ? minutes : null;
}

/** A whole number no greater than `max`, or null. */
export function wholeNumber(value: string, max: number): number | null {
    const text = value.trim();
    if (!/^\d{1,4}$/.test(text)) return null;
    const n = Number(text);
    return n <= max ? n : null;
}
