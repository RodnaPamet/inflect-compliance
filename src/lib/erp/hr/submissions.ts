/**
 * How a record prepared for the Employment Register moves (Inflect Business
 * P22.2), and when a person may start work. Pure; the database's guards hold
 * the same steps.
 *
 *   DRAFT -> VALIDATED -> APPROVED -> READY -> RECEIVED -> ACCEPTED | REJECTED
 *                                       |         `-> AWAITING_EVIDENCE -> …
 *                                       `-> UNKNOWN -> RECEIVED
 *
 * READY is the handoff: a person files the record at НАП's portal. RECEIVED
 * is the portal's incoming number, and proves delivery only. ACCEPTED needs
 * the registration protocol. DISPATCHING is direct submission, which is off
 * (U17), so no step leads into it. UNKNOWN, RECEIVED and AWAITING_EVIDENCE
 * all block another record for the same event until they are settled.
 *
 * @module lib/erp/hr/submissions
 */

export type SubmissionStatus =
    | 'DRAFT'
    | 'VALIDATED'
    | 'APPROVED'
    | 'READY'
    | 'DISPATCHING'
    | 'RECEIVED'
    | 'AWAITING_EVIDENCE'
    | 'UNKNOWN'
    | 'ACCEPTED'
    | 'REJECTED'
    | 'CANCELLED';

export type SubmissionKind = 'INITIAL' | 'REMEDIATION' | 'CORRECTION';

const STEPS: Readonly<Record<SubmissionStatus, readonly SubmissionStatus[]>> = {
    DRAFT: ['VALIDATED', 'CANCELLED'],
    VALIDATED: ['APPROVED', 'CANCELLED'],
    APPROVED: ['READY', 'CANCELLED'],
    READY: ['RECEIVED', 'UNKNOWN', 'CANCELLED'],
    DISPATCHING: [],
    RECEIVED: ['ACCEPTED', 'REJECTED', 'AWAITING_EVIDENCE'],
    AWAITING_EVIDENCE: ['ACCEPTED', 'REJECTED'],
    UNKNOWN: ['RECEIVED', 'CANCELLED'],
    ACCEPTED: [],
    REJECTED: [],
    CANCELLED: [],
};

/** Whether a record may move from one status to another. */
export function submissionStepAllowed(from: SubmissionStatus, to: SubmissionStatus): boolean {
    return STEPS[from].includes(to);
}

/** Settled records: only then may another be prepared for the event. */
export const SETTLED_SUBMISSIONS: readonly SubmissionStatus[] = ['ACCEPTED', 'REJECTED', 'CANCELLED'];

/** Whether a record is still under way, and so blocks another for its event. */
export function submissionIsOpen(status: SubmissionStatus): boolean {
    return !SETTLED_SUBMISSIONS.includes(status);
}

/** Why a handed-off record was given up without a protocol. */
export const SUBMISSION_CANCEL_CODES = ['PREPARED_WRONG', 'NOT_SENT', 'NOT_RECEIVED_BY_PORTAL', 'EVENT_WITHDRAWN'] as const;
export type SubmissionCancelCode = (typeof SUBMISSION_CANCEL_CODES)[number];

/** Why the register refused a record. The protocol's own words are kept beside it, encrypted. */
export const SUBMISSION_REFUSAL_CODES = [
    'IDENTIFIER_MISMATCH',
    'MANDATE_INVALID',
    'DUPLICATE_RECORD',
    'CONTRACT_DATA_INVALID',
    'PRIOR_RECORD_MISSING',
    'OTHER',
] as const;
export type SubmissionRefusalCode = (typeof SUBMISSION_REFUSAL_CODES)[number];

/** What the next record of an event may be. */
export type NextSubmission =
    | { readonly kind: 'NONE'; readonly why: 'RECORD_UNDER_WAY' | 'EVENT_CANCELLED' }
    | { readonly kind: 'INITIAL'; readonly answers: null }
    | { readonly kind: 'REMEDIATION' | 'CORRECTION'; readonly answers: string };

/**
 * The record an event may have prepared next. A refusal is answered by a
 * REMEDIATION of that refused record. Once a record is accepted, a mistake in
 * it is a CORRECTION of the accepted one. The two are never the same act.
 */
export function nextSubmission(
    eventStatus: 'OPEN' | 'REGISTERED' | 'CANCELLED',
    attempts: ReadonlyArray<{ readonly id: string; readonly attempt: number; readonly status: SubmissionStatus }>,
): NextSubmission {
    if (eventStatus === 'CANCELLED') return { kind: 'NONE', why: 'EVENT_CANCELLED' };
    if (attempts.some((a) => submissionIsOpen(a.status))) return { kind: 'NONE', why: 'RECORD_UNDER_WAY' };
    const latest = (status: SubmissionStatus) =>
        attempts.filter((a) => a.status === status).sort((a, b) => b.attempt - a.attempt)[0];
    const accepted = latest('ACCEPTED');
    const rejected = latest('REJECTED');
    // A refused correction is answered as a refusal: the accepted record stands meanwhile.
    if (rejected && (!accepted || rejected.attempt > accepted.attempt)) return { kind: 'REMEDIATION', answers: rejected.id };
    if (accepted) return { kind: 'CORRECTION', answers: accepted.id };
    return { kind: 'INITIAL', answers: null };
}

/** What still stops a person from starting work. */
export const START_BLOCKERS = ['HIRE_NOT_RECORDED', 'NOT_SUBMITTED', 'NO_PROTOCOL', 'REFUSED', 'NO_EMPLOYEE_COPY'] as const;
export type StartBlocker = (typeof START_BLOCKERS)[number];

/**
 * Why a person may not start yet, or null when they may. A generated file, an
 * upload or a portal receipt is not a registration: only an accepted record
 * whose protocol is held, and whose copy the employee has, clears the start.
 */
export function startBlocker(
    hire: {
        readonly attempts: ReadonlyArray<{ readonly attempt: number; readonly status: SubmissionStatus; readonly employeeCopyOn: string | null }>;
    } | null,
): StartBlocker | null {
    if (!hire) return 'HIRE_NOT_RECORDED';
    const accepted = hire.attempts.filter((a) => a.status === 'ACCEPTED');
    if (accepted.length > 0) return accepted.some((a) => a.employeeCopyOn !== null) ? null : 'NO_EMPLOYEE_COPY';
    const latest = [...hire.attempts].filter((a) => a.status !== 'CANCELLED').sort((a, b) => b.attempt - a.attempt)[0];
    if (!latest) return 'NOT_SUBMITTED';
    if (latest.status === 'REJECTED') return 'REFUSED';
    return ['RECEIVED', 'AWAITING_EVIDENCE', 'UNKNOWN'].includes(latest.status) ? 'NO_PROTOCOL' : 'NOT_SUBMITTED';
}
