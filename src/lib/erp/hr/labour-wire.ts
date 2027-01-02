/**
 * What ERP answers and takes about the Labour Code's limits (Inflect Business
 * P32.3). Types only, shared by the usecases, the routes and the screens.
 *
 * @module lib/erp/hr/labour-wire
 */
import type { OvertimeCase, OvertimeFinding, OvertimePersonStatement, OvertimeUse } from './labour-limits';
import type { YearDays } from './leave';
import type { LeavePostponedFor } from './leave-years';

/** The case of КТ чл. 144 somebody's overtime was for, as it was stated. */
export interface OvertimeCaseFacts {
    readonly overtimeCase: OvertimeCase;
    readonly orderNumber: string;
    readonly orderedOn: string;
    readonly person: OvertimePersonStatement;
    readonly agreedOn: string | null;
    readonly restDayOn: string | null;
}
export interface OvertimeCaseInput extends OvertimeCaseFacts {
    /** The number on screen; 0 before the first. */
    readonly expectedNo: number;
}

export interface OvertimeShiftView {
    readonly shiftId: string;
    readonly workedOn: string;
    readonly shiftStatus: 'RECORDED' | 'APPROVED';
    /** The overtime itself, not the whole shift. */
    readonly startsAt: string;
    readonly endsAt: string;
    readonly timeZone: string;
    readonly workingDayMinutes: number;
    readonly restDayMinutes: number;
    readonly holidayMinutes: number;
    readonly nightMinutes: number;
    /** 0 before a case is recorded. */
    readonly caseNo: number;
    readonly stated: OvertimeCaseFacts | null;
}

export interface OvertimePersonView {
    readonly employmentId: string;
    readonly employmentNumber: string;
    readonly employeeName: string | null;
    readonly use: OvertimeUse;
    readonly findings: readonly OvertimeFinding[];
    /** What `acknowledge` names, so nobody answers for findings they did not see. */
    readonly findingsHash: string;
    readonly acknowledgement: {
        readonly recordNo: number;
        /** False when the findings changed since: it has to be given again. */
        readonly current: boolean;
        readonly reason: string;
        readonly byName: string | null;
        readonly at: string;
    } | null;
    readonly shifts: readonly OvertimeShiftView[];
    readonly can: {
        readonly recordCase: boolean;
        readonly acknowledge: boolean;
        /** Somebody else with the payroll key answers, or a case is recorded first: this reader is not shown all that was found. */
        readonly needsCase: boolean;
    };
}

export interface OvertimeMonthView {
    readonly bookId: string;
    readonly periodCode: string;
    /** Whether the month waits for an answer about its findings. Before 2027 they are only shown. */
    readonly enforced: boolean;
    readonly yearHours: number;
    readonly people: readonly OvertimePersonView[];
}

export interface OvertimeAgreementView {
    readonly id: string;
    readonly agreementNumber: number;
    readonly fromYear: number;
    readonly yearHours: number;
    readonly sourceReference: string;
    readonly status: 'DRAFT' | 'APPROVED' | 'REJECTED';
    readonly preparedByName: string | null;
    readonly preparedAt: string;
    readonly decidedByName: string | null;
    readonly decidedAt: string | null;
    readonly version: number;
    readonly can: { readonly decide: boolean };
}
export interface OvertimeAgreementsView {
    readonly bookId: string;
    readonly latestNumber: number;
    /** Newest first. */
    readonly agreements: readonly OvertimeAgreementView[];
    readonly can: { readonly propose: boolean };
}
export interface OvertimeAgreementInput {
    readonly fromYear: number;
    /** 150, which ends an agreement, to 300. */
    readonly yearHours: number;
    readonly sourceReference: string;
    readonly expectedNumber: number;
}

/** One line of the book of overtime (НРВПО чл. 18, ал. 1). */
export interface OvertimeBookRow {
    readonly shiftId: string;
    readonly employmentNumber: string;
    readonly statutoryName: string | null;
    readonly orderNumber: string | null;
    readonly orderedOn: string | null;
    readonly overtimeCase: OvertimeCase | null;
    readonly startsAt: string;
    readonly endsAt: string;
    readonly timeZone: string;
    readonly minutes: number;
    readonly nightMinutes: number;
    readonly dayKind: 'WORKING_DAY' | 'REST_DAY' | 'HOLIDAY' | 'MIXED';
    /** What was paid for it; null until the month's payroll is approved. */
    readonly amountMinor: number | null;
    readonly restDayOn: string | null;
}

/** What a year's report to the Labour Inspectorate adds up (КТ чл. 149, ал. 2). */
export interface OvertimeYearReport {
    readonly year: number;
    readonly dueOn: string;
    readonly people: number;
    readonly minutes: number;
    readonly workingDayMinutes: number;
    readonly restDayMinutes: number;
    readonly holidayMinutes: number;
    readonly nightMinutes: number;
    /** By the case of чл. 144; `overtimeCase` null is what nobody stated. */
    readonly byCase: ReadonlyArray<{ readonly overtimeCase: OvertimeCase | null; readonly people: number; readonly minutes: number }>;
    readonly overYearLimit: number;
    readonly yearHours: number;
    readonly agreementReference: string | null;
    /** Months of the year whose time is not approved, so their overtime is not in it. */
    readonly openMonths: readonly string[];
    readonly withoutOrder: number;
    readonly withoutAmount: number;
}

export interface OvertimeBookView {
    readonly bookId: string;
    readonly employerName: string;
    readonly year: number;
    readonly rows: readonly OvertimeBookRow[];
    readonly report: OvertimeYearReport;
}

// ─── Leave ────────────────────────────────────────────────────────────────

/** What was stated about somebody's leave, for whoever keeps the record. */
export interface LeaveStatements {
    readonly service: { readonly recordNo: number; readonly months: number | null; readonly evidence: string | null };
    readonly openingYears: { readonly recordNo: number; readonly years: readonly YearDays[] | null; readonly evidence: string | null };
    readonly postponed: ReadonlyArray<{ readonly year: number; readonly recordNo: number; readonly days: number; readonly reasonEndedIn: number | null; readonly postponedFor: LeavePostponedFor }>;
    readonly canRecord: boolean;
}

export type LeaveStatementInput = { readonly expectedNo: number } & (
    | { readonly statement: 'SERVICE_BEFORE'; readonly months: number; readonly evidence: string }
    | { readonly statement: 'OPENING_YEARS'; readonly years: readonly YearDays[]; readonly evidence: string }
    | { readonly statement: 'LEAVE_POSTPONED'; readonly year: number; readonly days: number; readonly reasonEndedIn: number | null; readonly postponedFor: LeavePostponedFor }
);
