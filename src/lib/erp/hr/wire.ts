/**
 * What ERP's employment API answers and takes (Inflect Business P22). Types
 * only, shared by the usecases, the routes and the screens. Every date is a
 * `YYYY-MM-DD` day; every instant is ISO text; people outside the employee
 * themself are ids with a display name resolved at read time.
 *
 * What is NOT here is the point: no list or detail type carries a salary, a
 * personal identifier, a bank account, a prepared record or a medical fact.
 * Each has a type and a route of its own, behind its own restricted key.
 *
 * @module lib/erp/hr/wire
 */
import type { ErpPayCodeName as ErpPayCode } from './months';
import type { StartBlocker, SubmissionKind, SubmissionStatus } from './submissions';
import type { EmploymentEventKind, RegisterFactKind } from './deadlines';
import type { HoursBasis } from './register-codes';
import type { EndFacts, PersonNames } from './register-record';
import type { LeaveNotice, LeaveYear } from './leave-years';

export type EmploymentStatus = 'PREPARING' | 'READY_TO_START' | 'ACTIVE' | 'ENDED' | 'CANCELLED';
export type EventStatus = 'OPEN' | 'REGISTERED' | 'CANCELLED';
export type ContractChange = 'INITIAL' | 'AMENDMENT' | 'CORRECTION';
export type ContractBasis = 'INDEFINITE' | 'FIXED_TERM' | 'PROBATION';
export type IdentifierKind = 'EGN' | 'LNCH' | 'NAP_SERVICE_NUMBER';
export type TerminationGround =
    | 'MUTUAL_AGREEMENT'
    | 'EMPLOYEE_NOTICE'
    | 'EMPLOYER_NOTICE'
    | 'TERM_EXPIRED'
    | 'PROBATION_ENDED'
    | 'DISCIPLINARY'
    | 'OTHER_STATUTORY';
export type AbsenceKind = 'PAID_LEAVE' | 'UNPAID_LEAVE' | 'SICKNESS';
export type AbsenceStatus = 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
export type ShiftKind = 'PLANNED' | 'WORKED';
export type ShiftStatus = 'RECORDED' | 'APPROVED' | 'VOIDED';
export type ReopenCause = 'LATE_TIME_ENTRY' | 'LATE_ABSENCE' | 'WRONG_SCHEDULE' | 'PAYROLL_QUERY';
export type DeadlineState = 'ON_TIME' | 'DUE_SOON' | 'LATE';

/** A page of a list: `nextCursor` is null on the last one. */
export interface HrPage<T> {
    readonly items: T[];
    readonly nextCursor: string | null;
}

/** What the person reading may do; decided by the server, never by a page. */
export interface HrAccess {
    readonly view: boolean;
    readonly manage: boolean;
    readonly approve: boolean;
    readonly team: boolean;
    readonly payroll: boolean;
    readonly bank: boolean;
    readonly medical: boolean;
    /** The recovery switches (`src/lib/erp/hr/brakes.ts`). */
    readonly handoffOpen: boolean;
    readonly timeApprovalOpen: boolean;
}

// ─── P22.1 ────────────────────────────────────────────────────────────────

export interface EmploymentRow {
    readonly id: string;
    readonly employmentNumber: string;
    readonly employeeId: string;
    /** The HRIS name; null when the Employee row is gone. */
    readonly employeeName: string | null;
    readonly positionTitle: string | null;
    readonly status: EmploymentStatus;
    readonly scheduledStartOn: string;
    readonly actualStartOn: string | null;
    readonly endedOn: string | null;
    readonly restricted: boolean;
    /** The open event with the nearest deadline. */
    readonly nextDeadline: { readonly eventId: string; readonly kind: EmploymentEventKind; readonly dueOn: string; readonly state: DeadlineState } | null;
}

/** What the register's file states of a contract and nothing else here uses. Null while nobody recorded it. */
export interface RegisterTerms {
    /** Field 12 of the record: three digits. */
    readonly registerBasis: string | null;
    /** КИД, four digits; `0000` for work that only supports the employer's activities. */
    readonly activityCode: string | null;
    /** ЕКАТТЕ, five digits; `00000` and `99999` where there is no one settlement. */
    readonly workplaceCode: string | null;
    readonly hoursBasis: HoursBasis | null;
}

export interface ContractVersionView extends RegisterTerms {
    readonly id: string;
    readonly revision: number;
    readonly changeKind: ContractChange;
    readonly correctsRevision: number | null;
    /** A later version corrected this one, so it is out of force. */
    readonly corrected: boolean;
    readonly inForce: boolean;
    readonly signedOn: string;
    readonly effectiveFrom: string;
    readonly positionTitle: string;
    readonly occupationCode: string;
    readonly contractBasis: ContractBasis;
    readonly termEndsOn: string | null;
    readonly workDays: number[];
    readonly dailyMinutes: number;
    readonly startMinute: number;
    readonly breakMinutes: number;
    readonly annualLeaveDays: number;
    readonly createdAt: string;
}

export interface SubmissionView {
    readonly id: string;
    readonly attempt: number;
    readonly submissionKind: SubmissionKind;
    readonly correctsAttempt: number | null;
    readonly status: SubmissionStatus;
    readonly submitBy: string;
    readonly preparedByName: string | null;
    readonly approvedByName: string | null;
    readonly approvedAt: string | null;
    readonly handedOffAt: string | null;
    readonly portalReference: string | null;
    readonly receivedOn: string | null;
    readonly protocolReference: string | null;
    readonly protocolOn: string | null;
    readonly protocolSha256: string | null;
    readonly outcomeCode: string | null;
    /** Only for a payroll reader; `registerRefusalTextWithheld` says one exists. */
    readonly registerRefusalText: string | null;
    readonly registerRefusalTextWithheld: boolean;
    readonly remediateBy: string | null;
    readonly employeeCopyOn: string | null;
    readonly version: number;
    /** The steps the caller may take now. */
    readonly can: { readonly [S in SubmissionStep | 'APPROVE']: boolean };
}

export interface EmploymentEventView {
    readonly id: string;
    readonly employmentId: string;
    readonly employmentNumber: string;
    readonly employeeName: string | null;
    readonly eventKind: EmploymentEventKind;
    readonly contractRevision: number | null;
    readonly occurredOn: string;
    readonly effectiveOn: string;
    readonly submitBy: string;
    /** The contract was corrected after the register accepted it: the day a correcting record is due. */
    readonly correctBy: string | null;
    readonly deadlineState: DeadlineState | null;
    readonly terminationGround: TerminationGround | null;
    readonly status: EventStatus;
    readonly escalationReference: string | null;
    readonly escalatedAt: string | null;
    /** The labour inspectorate's prescription a late record is entered on. */
    readonly prescriptionNumber: string | null;
    readonly prescriptionOn: string | null;
    readonly version: number;
    readonly submissions: SubmissionView[];
    /** Null when a record may be prepared now; otherwise why not. */
    readonly prepareRefusal: string | null;
    readonly can: { readonly prepare: boolean; readonly escalate: boolean; readonly prescribe: boolean; readonly cancel: boolean };
}

export interface EmploymentDetail extends Omit<EmploymentRow, 'nextDeadline'> {
    readonly registeredStartOn: string | null;
    readonly timeZone: string;
    readonly accountUserId: string | null;
    readonly accountName: string | null;
    readonly restrictedAt: string | null;
    readonly restrictionBasis: 'DSAR_ERASURE' | 'HR_REQUEST' | null;
    readonly version: number;
    /** The reader's own employment: they read it and a colleague changes it. */
    readonly own: boolean;
    readonly contracts: ContractVersionView[];
    readonly events: EmploymentEventView[];
    /** Why the person may not start yet; null once they may. */
    readonly startBlocker: StartBlocker | null;
    readonly hasStatutoryRecord: boolean;
    readonly can: {
        readonly amend: boolean;
        /** A wrong version is corrected for good, also after the employment ended. */
        readonly correct: boolean;
        readonly start: boolean;
        readonly terminate: boolean;
        readonly end: boolean;
        readonly cancel: boolean;
        readonly restrict: boolean;
        readonly linkAccount: boolean;
        readonly readPay: boolean;
        readonly readBank: boolean;
    };
}

/** `erp.payroll_view` only. `bankIban` is masked without `erp.bank_view`. */
export interface StatutoryView {
    readonly employeeId: string;
    readonly statutoryName: string;
    readonly identifierKind: IdentifierKind;
    readonly personalIdentifier: string;
    readonly bankIban: string | null;
    readonly bankIbanMasked: boolean;
    readonly version: number;
}

/** `erp.payroll_view` only. */
export interface PayView {
    readonly items: Array<{ readonly revision: number; readonly effectiveFrom: string; readonly baseSalary: string; readonly currency: string; readonly inForce: boolean }>;
}

export interface ContractTermsInput extends Partial<RegisterTerms> {
    readonly signedOn: string;
    readonly effectiveFrom: string;
    readonly positionTitle: string;
    readonly occupationCode: string;
    readonly contractBasis: ContractBasis;
    readonly termEndsOn?: string | null;
    readonly workDays: number[];
    readonly dailyMinutes: number;
    readonly startMinute: number;
    readonly breakMinutes: number;
    readonly annualLeaveDays: number;
    /** Decimal text; required on the first contract. Absent keeps the former pay. */
    readonly baseSalary?: string;
    readonly salaryCurrency?: string;
}

export interface EmploymentCreateInput {
    readonly bookId: string;
    readonly employeeId: string;
    readonly accountUserId?: string | null;
    readonly contract: ContractTermsInput;
    readonly statutory?: StatutoryInput;
    /** What makes the profile one this module may handle. */
    readonly profile: 'PRIVATE_SECTOR_LABOUR_CONTRACT';
    readonly createKey: string;
}

export interface StatutoryInput {
    readonly statutoryName: string;
    readonly identifierKind: IdentifierKind;
    readonly personalIdentifier: string;
    readonly bankIban?: string | null;
}

export interface ContractChangeInput {
    readonly changeKind: 'AMENDMENT' | 'CORRECTION';
    readonly correctsVersionId?: string;
    readonly terms: ContractTermsInput;
    readonly expectedVersion: number;
    readonly commandId: string;
}

export interface TerminationInput {
    readonly occurredOn: string;
    readonly effectiveOn: string;
    readonly terminationGround: TerminationGround;
    readonly expectedVersion: number;
}

/** An Employee the HRIS keeps, offered when an employment is opened. */
export interface HrPersonOption {
    readonly employeeId: string;
    readonly name: string;
    readonly hasLiveEmployment: boolean;
}

/** What an HR person picks by name: the employer's books, and the authorities in force for the register. */
export interface HrEmployerChoices {
    readonly books: { readonly id: string; readonly code: string; readonly entityLabel: string }[];
    readonly authorities: { readonly id: string; readonly representativeRef: string; readonly validTo: string }[];
}

// ─── P22.2 ────────────────────────────────────────────────────────────────

export type SubmissionStep = 'VALIDATE' | 'HAND_OFF' | 'RECEIPT' | 'AWAIT_EVIDENCE' | 'UNKNOWN' | 'ACCEPTED' | 'REJECTED' | 'EMPLOYEE_COPY' | 'CANCEL';

/** What the register's file needs beside the contract. Absent keeps what the event's last record said; null clears it. */
export interface RegisterDetailsInput {
    readonly names?: PersonNames | null;
    readonly garnishment?: boolean | null;
    readonly end?: Partial<EndFacts> | null;
    /** What happened since the accepted record, when it held no mistake. It sets the record's own term. */
    readonly because?: { readonly kind: RegisterFactKind; readonly on: string };
}

/** What stands between an approved record and its file, by name and never by value. */
export interface RegisterFileState {
    readonly missing: readonly string[];
    readonly problems: readonly { readonly field: string; readonly code: string }[];
    /** A reason no detail mends, as the last part of its code. */
    readonly obstacle: 'RECORD_OLD' | 'PRIOR_UNKNOWN' | 'LATER_RECORDS_STAND' | null;
    /** The file deletes the filed record and files it anew: a part of its key changed. */
    readonly replaces: boolean;
    /** The term has passed, so a prescription is needed. */
    readonly late: boolean;
    readonly prescribed: boolean;
    readonly canWrite: boolean;
}

/** `erp_hr.manage`; approving is its own route under `erp_hr.approve`. */
export type SubmissionStepInput = { readonly expectedVersion: number } & (
    | { readonly step: 'VALIDATE' }
    | { readonly step: 'HAND_OFF'; readonly authorityId: string; readonly recordsLostEffectId?: string }
    | { readonly step: 'RECEIPT'; readonly portalReference: string; readonly receivedOn: string }
    | { readonly step: 'AWAIT_EVIDENCE' }
    | { readonly step: 'UNKNOWN' }
    | { readonly step: 'ACCEPTED'; readonly protocolReference: string; readonly protocolOn: string; readonly protocolSha256: string; readonly registeredStartOn?: string }
    | { readonly step: 'REJECTED'; readonly protocolReference: string; readonly protocolOn: string; readonly protocolSha256: string; readonly outcomeCode: string; readonly registerRefusalText?: string }
    | { readonly step: 'EMPLOYEE_COPY'; readonly employeeCopyOn: string }
    | { readonly step: 'CANCEL'; readonly outcomeCode: string }
);

/** What somebody has to do about an event, kept as shared tasks (U23). */
export type HrStepKind = 'REGISTER_RECORD' | 'EMPLOYEE_COPY' | 'LAST_TIME' | 'ACCESS_REVIEW';

/** Titles name the employment number and nothing about the person or the pay. */
export interface HrStepView {
    readonly taskId: string;
    readonly step: HrStepKind;
    readonly eventId: string;
    readonly title: string;
    readonly dueOn: string | null;
    readonly assigneeName: string | null;
    readonly done: boolean;
    /** The register steps complete with the record; the others by a person. */
    readonly canComplete: boolean;
}

// ─── P22.3 ────────────────────────────────────────────────────────────────

export interface ShiftView {
    readonly id: string;
    readonly employmentId: string;
    readonly employmentNumber: string;
    readonly employeeName: string | null;
    readonly shiftKind: ShiftKind;
    readonly shiftStatus: ShiftStatus;
    readonly workedOn: string;
    readonly startsAt: string;
    readonly endsAt: string;
    readonly timeZone: string;
    readonly breakMinutes: number;
    readonly overtimeMinutes: number;
    readonly version: number;
    readonly can: {
        readonly approve: boolean;
        readonly void: boolean;
        /** A planned shift that is over and not yet recorded as worked. */
        readonly confirm: boolean;
    };
}

/** An absence as HR reads it. Without `erp.medical_view` sickness reads `RESTRICTED`. */
export interface AbsenceView {
    readonly id: string;
    readonly employmentId: string;
    readonly employmentNumber: string;
    readonly employeeName: string | null;
    readonly absenceKind: AbsenceKind | 'RESTRICTED';
    readonly absenceStatus: AbsenceStatus;
    readonly startsOn: string;
    readonly endsOn: string;
    readonly workingDays: number;
    readonly version: number;
    readonly can: { readonly decide: boolean; readonly cancel: boolean; readonly readMedical: boolean; /** The leave balance and the sickness details; never one's own. */ readonly changeRecord: boolean };
}

/** `erp.medical_view` only. */
export interface MedicalView {
    readonly absenceId: string;
    readonly medicalCertificateRef: string | null;
    readonly medicalNote: string | null;
    readonly version: number;
}

export interface LeaveBalanceView {
    readonly employmentId: string;
    /** The day the balance is counted through: 31 December of the year. */
    readonly through: string;
    readonly opening: number;
    readonly earned: number;
    readonly taken: number;
    readonly requested: number;
    /** What lapsed and can be used no more (КТ чл. 176а). */
    readonly lapsed: number;
    readonly available: number;
    readonly openingRecorded: boolean;
    /** Each year's leave, the oldest first, and when what is left of it lapses. */
    readonly years: readonly LeaveYear[];
    readonly notices: readonly LeaveNotice[];
}

/** One person reporting to the caller now, and the dates they are away. */
export interface TeamMemberAvailability {
    readonly employmentId: string;
    readonly employeeName: string | null;
    /** Approved dates away, whatever the reason: no kind, ever. */
    readonly away: Array<{ readonly startsOn: string; readonly endsOn: string }>;
}

/** Leave a direct report asked for and the caller may decide. Never sickness. */
export interface TeamLeaveRequest {
    readonly absenceId: string;
    readonly employmentId: string;
    readonly employeeName: string | null;
    readonly absenceKind: 'PAID_LEAVE' | 'UNPAID_LEAVE';
    readonly startsOn: string;
    readonly endsOn: string;
    readonly workingDays: number;
    readonly version: number;
}

export interface TeamAvailability {
    readonly from: string;
    readonly to: string;
    readonly members: TeamMemberAvailability[];
    readonly requests: TeamLeaveRequest[];
}

/** The caller's own leave. `employment` is null when HR linked no employment to them. */
export interface MyLeave {
    readonly employment: { readonly id: string; readonly employmentNumber: string } | null;
    readonly balance: LeaveBalanceView | null;
    readonly absences: AbsenceView[];
}

export interface LeaveRequestInput {
    readonly absenceKind: AbsenceKind;
    readonly startsOn: string;
    readonly endsOn: string;
    readonly commandId: string;
}

export interface MonthLineView {
    readonly employmentId: string;
    readonly employmentNumber: string;
    readonly employeeName: string | null;
    /** `PAID_LEAVE`, `UNPAID_LEAVE` and `SICKNESS` read `ABSENCE` without `erp.medical_view`. */
    readonly payCode: ErpPayCode | 'ABSENCE';
    readonly minutes: number;
    readonly days: number;
    readonly adjustedMinutes: number;
    readonly adjustedDays: number;
}

export interface MonthBlockerView {
    readonly employmentId: string | null;
    readonly employmentNumber: string | null;
    readonly code: string;
    readonly day: string | null;
}

export interface MonthView {
    readonly bookId: string;
    readonly periodCode: string;
    readonly state: 'OPEN' | 'APPROVED' | 'REOPENED';
    /** The live approval's revision, else the last one's; 0 before any. */
    readonly revision: number;
    readonly version: number | null;
    readonly contentHash: string | null;
    readonly approvedAt: string | null;
    readonly approvedByName: string | null;
    readonly reopenCause: ReopenCause | null;
    readonly reopenedAt: string | null;
    readonly blockers: MonthBlockerView[];
    /** What an approver should know, and which stops nothing. Read now, for an approved month too. */
    readonly warnings: MonthBlockerView[];
    /** What is approved, or what approving now would write. */
    readonly lines: MonthLineView[];
    readonly can: { readonly approve: boolean; readonly reopen: boolean };
}
