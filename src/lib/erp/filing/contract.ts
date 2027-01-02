/**
 * The words a corporate tax or SAF-T filing is described in (Inflect Business
 * P19). Pure and client-safe: no server import.
 *
 * VAT returns and VIES statements keep their own packages (P17), and the
 * annual financial statements their own publication (P18). They are separate
 * services with separate channels, so nothing here speaks for them.
 */
import { addCalendarDays } from '@/lib/working-days';
import type { ErpFilingServiceCode } from '../nap-authority';

export const ERP_PACKET_SERVICES = ['CIT_ANNUAL_RETURN', 'SAF_T'] as const;
export type ErpPacketService = (typeof ERP_PACKET_SERVICES)[number];

export const ERP_DATASET_KINDS = ['ANNUAL_RETURN', 'MONTHLY', 'ANNUAL', 'ON_DEMAND'] as const;
export type ErpDatasetKind = (typeof ERP_DATASET_KINDS)[number];

export const ERP_PACKET_STATUSES = ['BUILDING', 'DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'WITHDRAWN', 'INVALIDATED'] as const;
export type ErpPacketStatus = (typeof ERP_PACKET_STATUSES)[number];
/** While a packet is one of these and not settled, no other is prepared for its period. */
export const OPEN_PACKET_STATUSES = ['BUILDING', 'DRAFT', 'PENDING_APPROVAL', 'APPROVED'] as const;

export const ERP_PACKET_PART_KINDS = ['SAFT_XML', 'CIT_SCHEDULE', 'CIT_SCHEDULE_CSV', 'CIT_RETURN_XML'] as const;
export type ErpPacketPartKind = (typeof ERP_PACKET_PART_KINDS)[number];

/** Why a person closes a packet. `NOT_SUBMITTED`: it was handed off and nothing was sent. */
export const ERP_PACKET_WITHDRAW_CODES = ['PREPARED_IN_ERROR', 'SOURCE_CHANGES_COMING', 'NOT_SUBMITTED'] as const;

export const ERP_AMENDMENT_BASES = ['REPLACE_BEFORE_DEADLINE', 'STATUTORY_CORRECTION', 'WRITTEN_NOTICE', 'REJECTED_BY_AUTHORITY'] as const;
export type ErpAmendmentBasis = (typeof ERP_AMENDMENT_BASES)[number];

export const ERP_SCOPE_DECISIONS = ['IN_SCOPE', 'OUT_OF_SCOPE'] as const;
export type ErpScopeDecision = (typeof ERP_SCOPE_DECISIONS)[number];

/** One thing the build found. Codes and ids only; `subject` never carries a personal number. */
export interface FilingFinding {
    readonly code: string;
    readonly severity: 'BLOCKER' | 'WARNING';
    /** What it is about: a record's id or number, a section, a field path. */
    readonly subject?: string;
    /** Plain values for the sentence the screen makes: amounts as minor-unit text, counts, codes. */
    readonly values?: Readonly<Record<string, string>>;
}
/** A packet stores this many findings and counts the rest. */
export const FILING_FINDINGS_MAX = 500;

/** Accepted warnings are compared as a list, so both sides use one order. */
export function warningCodesOf(findings: readonly FilingFinding[]): string[] {
    return [...new Set(findings.filter((f) => f.severity === 'WARNING').map((f) => f.code))].sort();
}

/**
 * The first and last period year a filing may name. A deadline falls in the
 * year after its period, and the table of Orthodox Easter that moves one off
 * a holiday ends with 2099, so 2098 is the last period whose day is known.
 */
export const FILING_FIRST_YEAR = 2000;
export const FILING_LAST_YEAR = 2098;

/** Whether a period label or a day begins with a year a filing can be about. */
export function filingYearKnown(label: string): boolean {
    const year = Number(label.slice(0, 4));
    return Number.isInteger(year) && year >= FILING_FIRST_YEAR && year <= FILING_LAST_YEAR;
}

const YEAR = /^\d{4}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (v: string): boolean => DAY.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

/** Which data set a period label asks a service for, or null when it is not one of its labels. */
export function datasetKindOf(service: ErpPacketService, label: unknown): ErpDatasetKind | null {
    if (typeof label !== 'string' || !filingYearKnown(label)) return null;
    if (service === 'CIT_ANNUAL_RETURN') return YEAR.test(label) ? 'ANNUAL_RETURN' : null;
    if (YEAR.test(label)) return 'ANNUAL';
    if (MONTH.test(label)) return 'MONTHLY';
    const [from, to, more] = label.split('..');
    if (more !== undefined || to === undefined) return null;
    const valid = (() => { try { return isDay(from) && isDay(to) && from <= to && filingYearKnown(to); } catch { return false; } })();
    return valid ? 'ON_DEMAND' : null;
}

/**
 * A filing period label: `YYYY-MM` for a monthly service and `YYYY` for an
 * annual one. A SAF-T file is monthly, annual (assets) or for a range of days
 * asked for (stock), `YYYY-MM-DD..YYYY-MM-DD`.
 */
export function isFilingPeriodFor(service: ErpFilingServiceCode, label: unknown): label is string {
    if (typeof label !== 'string') return false;
    if (service === 'CIT_ANNUAL_RETURN' || service === 'SAF_T') return datasetKindOf(service, label) !== null;
    return /^\d{4}-(0[1-9]|1[0-2])$/.test(label);
}

/** The first and last day of a period label. */
export function filingPeriodBounds(label: string): { startsOn: string; endsOn: string } {
    if (YEAR.test(label)) return { startsOn: `${label}-01-01`, endsOn: `${label}-12-31` };
    if (MONTH.test(label)) {
        const [y, m] = label.split('-').map(Number);
        const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
        return { startsOn: `${label}-01`, endsOn: addCalendarDays(next, -1) };
    }
    const [startsOn, endsOn] = label.split('..');
    return { startsOn, endsOn };
}

// ─── Attempts ─────────────────────────────────────────────────────────────

export const ERP_ATTEMPT_STATUSES = ['READY', 'DISPATCHING', 'UNKNOWN', 'RECEIVED', 'ACCEPTED', 'REJECTED', 'NOT_SENT'] as const;
export type ErpAttemptStatus = (typeof ERP_ATTEMPT_STATUSES)[number];
/** Nobody starts another attempt while one of these stands. */
export const OPEN_ATTEMPT_STATUSES = ['READY', 'DISPATCHING', 'UNKNOWN', 'RECEIVED'] as const;

export const ERP_ATTEMPT_EVENT_KINDS = [
    'PREPARED', 'HANDED_OFF', 'SIGNING_REFUSED', 'UNCERTAIN', 'RECEIPT', 'RECEIPT_WITHDRAWN', 'ACCEPTED', 'REJECTED', 'NOT_SENT', 'OWNER_CHANGED',
] as const;
export type ErpAttemptEventKind = (typeof ERP_ATTEMPT_EVENT_KINDS)[number];

/** Which steps an attempt may take from where it stands, and where each leaves it. */
export const ATTEMPT_STEPS: Readonly<Record<Exclude<ErpAttemptEventKind, 'PREPARED' | 'OWNER_CHANGED'>, { from: readonly ErpAttemptStatus[]; to: ErpAttemptStatus }>> = {
    HANDED_OFF: { from: ['READY'], to: 'DISPATCHING' },
    SIGNING_REFUSED: { from: ['READY', 'DISPATCHING'], to: 'NOT_SENT' },
    NOT_SENT: { from: ['READY', 'DISPATCHING', 'UNKNOWN'], to: 'NOT_SENT' },
    UNCERTAIN: { from: ['DISPATCHING'], to: 'UNKNOWN' },
    RECEIPT: { from: ['DISPATCHING', 'UNKNOWN'], to: 'RECEIVED' },
    /** The number was somebody else's or misread. What happened to the file is then unknown again. */
    RECEIPT_WITHDRAWN: { from: ['RECEIVED'], to: 'UNKNOWN' },
    ACCEPTED: { from: ['RECEIVED'], to: 'ACCEPTED' },
    REJECTED: { from: ['DISPATCHING', 'UNKNOWN', 'RECEIVED'], to: 'REJECTED' },
};
