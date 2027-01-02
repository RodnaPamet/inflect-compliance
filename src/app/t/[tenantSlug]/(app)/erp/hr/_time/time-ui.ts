/**
 * What ERP's time and leave screens share (Inflect Business P22.3): the API
 * paths, the month in the URL, clock times, badge tones and one word for each
 * reason somebody is away. Pure, so the pages and the client use the same rules.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import { MONTH_BLOCKER_CODES, MONTH_WARNING_CODES } from '@/lib/erp/hr/months';
import type {
    AbsenceKind,
    AbsenceStatus,
    AbsenceView,
    MonthBlockerView,
    MonthLineView,
    MonthView,
    ReopenCause,
    ShiftKind,
    ShiftStatus,
    ShiftView,
} from '@/lib/erp/hr/wire';

/** Whose midnight decides which month the pages open on. */
export const HR_TIME_ZONE = 'Europe/Sofia';
export const ERP_STALE = 'ERP_STALE_VERSION';
export const MONTH_PREVIEW_CHANGED = 'ERP_HR_MONTH_PREVIEW_CHANGED';
export const MONTH_APPROVAL_PAUSED = 'ERP_HR_MONTH_APPROVAL_PAUSED';

export const SHIFT_KINDS: readonly ShiftKind[] = ['PLANNED', 'WORKED'];
export const SHIFT_STATUSES: readonly ShiftStatus[] = ['RECORDED', 'APPROVED', 'VOIDED'];
export const ABSENCE_STATUSES: readonly AbsenceStatus[] = ['REQUESTED', 'APPROVED', 'REJECTED', 'CANCELLED'];
export const LEAVE_KINDS: readonly Exclude<AbsenceKind, 'SICKNESS'>[] = ['PAID_LEAVE', 'UNPAID_LEAVE'];
export const REOPEN_CAUSES: readonly ReopenCause[] = ['LATE_TIME_ENTRY', 'LATE_ABSENCE', 'WRONG_SCHEDULE', 'PAYROLL_QUERY'];

export const SHIFT_STATUS_VARIANT: Record<ShiftStatus, StatusBadgeVariant> = {
    RECORDED: 'info',
    APPROVED: 'success',
    VOIDED: 'neutral',
};
export const ABSENCE_STATUS_VARIANT: Record<AbsenceStatus, StatusBadgeVariant> = {
    REQUESTED: 'info',
    APPROVED: 'success',
    REJECTED: 'error',
    CANCELLED: 'neutral',
};
export const MONTH_STATE_VARIANT: Record<MonthView['state'], StatusBadgeVariant> = {
    OPEN: 'neutral',
    APPROVED: 'success',
    REOPENED: 'warning',
};

/**
 * The message for why somebody is away. A withheld reason has one word on
 * every screen, so a list, a sheet and a month line never tell it apart.
 */
export function awayReasonKey(kind: AbsenceView['absenceKind'] | 'ABSENCE'): string {
    return `erp.hrTime.absenceKind.${kind === 'ABSENCE' ? 'RESTRICTED' : kind}`;
}

const AWAY_CODES = new Set<MonthLineView['payCode']>(['PAID_LEAVE', 'UNPAID_LEAVE', 'SICKNESS', 'ABSENCE']);

export function payCodeKey(code: MonthLineView['payCode']): string {
    return AWAY_CODES.has(code) ? awayReasonKey(code as AbsenceKind | 'ABSENCE') : `erp.hrTime.payCode.${code}`;
}

export const ATTENDANCE_VIEWS = ['shifts', 'absences', 'overtime', 'months'] as const;
export type AttendanceView = (typeof ATTENDANCE_VIEWS)[number];

export function attendanceViewOf(raw: string | null | undefined): AttendanceView {
    return (ATTENDANCE_VIEWS as readonly string[]).includes(raw ?? '') ? (raw as AttendanceView) : 'shifts';
}

const MONTH = /^(20\d{2})-(0[1-9]|1[0-2])$/;

/** The month the URL names, else the one `today` is in. */
export function monthOf(raw: string | null | undefined, today: string): string {
    return raw && MONTH.test(raw) ? raw : today.slice(0, 7);
}

export function stepMonth(month: string, by: number): string {
    const [year, number] = month.split('-').map(Number);
    return new Date(Date.UTC(year, number - 1 + by, 1)).toISOString().slice(0, 7);
}

export function monthRange(month: string): { from: string; to: string } {
    const [year, number] = month.split('-').map(Number);
    return { from: `${month}-01`, to: new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10) };
}

/** `08:30` as minutes after midnight, or null when it is not a time. */
export function minuteOf(time: string): number | null {
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
    return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

export function hoursAndMinutes(total: number): { hours: number; minutes: number } {
    return { hours: Math.trunc(total / 60), minutes: Math.abs(total % 60) };
}

/** The shift's start and end on the clock of the place it was worked in. */
export function shiftTimes(shift: Pick<ShiftView, 'startsAt' | 'endsAt' | 'timeZone'>): string {
    const { start, end } = localTimes(shift);
    return `${start}–${end}`;
}

/** The same two times, each as a time field takes it. */
export function localTimes(shift: Pick<ShiftView, 'startsAt' | 'endsAt' | 'timeZone'>): { start: string; end: string } {
    const clock = new Intl.DateTimeFormat('en-GB', { timeZone: shift.timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    return { start: clock.format(new Date(shift.startsAt)), end: clock.format(new Date(shift.endsAt)) };
}

/** Minutes worked: the time between the ends, less the break. */
export function shiftWorkedMinutes(shift: Pick<ShiftView, 'startsAt' | 'endsAt' | 'breakMinutes'>): number {
    return Math.round((Date.parse(shift.endsAt) - Date.parse(shift.startsAt)) / 60_000) - shift.breakMinutes;
}

const KNOWN_CODES: readonly string[] = [...MONTH_BLOCKER_CODES, ...MONTH_WARNING_CODES];

export interface BlockerGroup {
    readonly key: string;
    /** A code this screen has a sentence for, else `OTHER`. */
    readonly code: string;
    readonly employmentNumber: string | null;
    readonly days: string[];
}

/** One entry for each thing in the way, or worth knowing, and employment, with its days together. */
export function groupBlockers(blockers: readonly MonthBlockerView[]): BlockerGroup[] {
    const groups = new Map<string, BlockerGroup>();
    for (const blocker of blockers) {
        const code = KNOWN_CODES.includes(blocker.code) ? blocker.code : 'OTHER';
        const key = `${code}:${blocker.employmentId ?? ''}`;
        const group = groups.get(key) ?? { key, code, employmentNumber: blocker.employmentNumber, days: [] };
        if (blocker.day) group.days.push(blocker.day);
        groups.set(key, group);
    }
    return [...groups.values()];
}

/** Whether approval may be offered at all: the server's word, nothing in the way, and not paused. */
export function mayOfferMonthApproval(month: MonthView, approvalOpen: boolean): boolean {
    return approvalOpen && month.can.approve && month.blockers.length === 0 && month.contentHash !== null;
}

const ROOT = '/erp/hr';

function withQuery(path: string, query: Record<string, string | null | undefined>): string {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) if (value) params.set(key, value);
    const text = params.toString();
    return text ? `${ROOT}${path}?${text}` : `${ROOT}${path}`;
}

export const hrTimePath = {
    shifts: (q: { month: string; employmentId?: string | null; kind?: string | null; status?: string | null; cursor?: string }) =>
        withQuery('/shifts', { ...monthRange(q.month), employmentId: q.employmentId, kind: q.kind, status: q.status, cursor: q.cursor }),
    recordShift: `${ROOT}/shifts`,
    planShifts: `${ROOT}/shifts/plan`,
    approveShifts: `${ROOT}/shifts/approvals`,
    confirmShifts: `${ROOT}/shifts/confirmations`,
    voidShift: (id: string) => `${ROOT}/shifts/${id}/void`,
    absences: (q: { month: string; employmentId?: string | null; status?: string | null; cursor?: string }) =>
        withQuery('/absences', { ...monthRange(q.month), employmentId: q.employmentId, status: q.status, cursor: q.cursor }),
    recordAbsence: `${ROOT}/absences`,
    decideAbsence: (id: string) => `${ROOT}/absences/${id}/decision`,
    cancelAbsence: (id: string) => `${ROOT}/absences/${id}/cancel`,
    medical: (id: string) => `${ROOT}/absences/${id}/medical`,
    leave: (employmentId: string) => `${ROOT}/employments/${employmentId}/leave`,
    employments: (q: { search?: string; limit: number }) => withQuery('/employments', { q: q.search, limit: String(q.limit) }),
    months: `${ROOT}/months`,
    month: (period: string) => `${ROOT}/months/${period}`,
    approveMonth: (period: string) => `${ROOT}/months/${period}/approval`,
    reopenMonth: (period: string) => `${ROOT}/months/${period}/reopen`,
    overtime: (period: string, bookId?: string | null) => withQuery(`/months/${period}/overtime`, { bookId }),
    answerOvertime: (period: string, employmentId: string) => `${ROOT}/months/${period}/overtime/${employmentId}`,
    overtimeCase: (shiftId: string) => `${ROOT}/shifts/${shiftId}/overtime-case`,
    leaveStatements: (employmentId: string) => `${ROOT}/employments/${employmentId}/leave/statements`,
    availability: (month: string) => withQuery('/availability', monthRange(month)),
    myLeave: `${ROOT}/my/leave`,
};
