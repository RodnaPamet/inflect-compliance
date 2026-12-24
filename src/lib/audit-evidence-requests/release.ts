/**
 * A release date (Infleqt Audit 4Uj, #6453; owner decisions 136-142): the day
 * a drafted request opens by itself, as the person who scheduled it.
 *
 * The rules a page and the server share. Pure, no server imports, so a client
 * component can offer exactly the days the server accepts.
 *
 *   • A release date is a calendar day. The release job opens a draft from
 *     08:00 on that day in the deployment's notification time zone
 *     (`NOTIFICATIONS_TZ`), the hour the due reminders run.
 *   • The earliest day is tomorrow: a draft wanted today is opened now.
 *   • The latest is `RELEASE_HORIZON_DAYS` ahead, so a typo of a year is
 *     refused rather than kept for ever.
 *   • A release that cannot be done is a failure with one of
 *     `RELEASE_FAILURES`; the date is cleared and nothing is retried.
 */

/** The latest release date is this many days after today. */
export const RELEASE_HORIZON_DAYS = 366;

/** Why a release was not done. Mirrors the CHECK `AuditEvidenceRequest_release_failure_shape`. */
export const RELEASE_FAILURES = [
    'SCHEDULER_NOT_A_MEMBER',
    'SCHEDULER_NOT_ACTIVE',
    'SCHEDULER_MAY_NOT_OPEN',
    'NO_REQUESTEE',
    'PEOPLE_NOT_ELIGIBLE',
    'AUDIT_READ_ONLY',
] as const;
export type ReleaseFailure = (typeof RELEASE_FAILURES)[number];

export type ReleaseDayRefusal = 'RELEASE_DATE_INVALID' | 'RELEASE_DATE_NOT_FUTURE' | 'RELEASE_DATE_TOO_FAR';

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A `YYYY-MM-DD` calendar day that exists, or null. */
export function parseDay(day: string): { y: number; m: number; d: number } | null {
    const match = DAY.exec(day);
    if (!match) return null;
    const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
    const t = new Date(Date.UTC(y, m - 1, d));
    if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
    return { y, m, d };
}

/** The calendar day of `instant` in `tz`, as `YYYY-MM-DD`. */
export function dayIn(instant: Date, tz: string): string {
    // en-CA renders YYYY-MM-DD.
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
        instant,
    );
}

/** `day` moved by `n` calendar days. */
export function addDays(day: string, n: number): string {
    const p = parseDay(day);
    if (!p) throw new Error(`Not a calendar day: ${day}`);
    return new Date(Date.UTC(p.y, p.m - 1, p.d + n)).toISOString().slice(0, 10);
}

/** The UTC midnight a `@db.Date` column stores for `day`. */
export function dayAsDate(day: string): Date {
    const p = parseDay(day);
    if (!p) throw new Error(`Not a calendar day: ${day}`);
    return new Date(Date.UTC(p.y, p.m - 1, p.d));
}

/** Whether `day` may be chosen as a release date when today is `today`. */
export function releaseDayRefusal(day: string, today: string): ReleaseDayRefusal | null {
    if (!parseDay(day)) return 'RELEASE_DATE_INVALID';
    if (day <= today) return 'RELEASE_DATE_NOT_FUTURE';
    if (day > addDays(today, RELEASE_HORIZON_DAYS)) return 'RELEASE_DATE_TOO_FAR';
    return null;
}

/**
 * The failure an opening refusal stands for, when the release job's opening
 * was refused for a reason that will not mend itself. Null for a refusal that
 * means the request is no longer a scheduled draft (somebody opened,
 * cancelled or re-dated it meanwhile): that is not a failure, it is a person's
 * later act, and the job leaves it alone.
 */
export function releaseFailureOf(reason: string | undefined): ReleaseFailure | null {
    switch (reason) {
        case 'NOT_A_REQUESTER':
        case 'NO_AUDIT_VIEW':
            return 'SCHEDULER_MAY_NOT_OPEN';
        case 'AUDIT_READ_ONLY':
            return 'AUDIT_READ_ONLY';
        case 'NO_REQUESTEE':
            return 'NO_REQUESTEE';
        case 'REQUESTER_NOT_ELIGIBLE':
        case 'REQUESTEE_NOT_ELIGIBLE':
        case 'TOO_MANY_REQUESTERS':
        case 'TOO_MANY_REQUESTEES':
        case 'ON_BOTH_SIDES':
            return 'PEOPLE_NOT_ELIGIBLE';
        default:
            return null;
    }
}
