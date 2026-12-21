/**
 * Pure rules for ERP books, fiscal periods and accounting policies (Inflect
 * Business P14.2). No database, no clock: every caller passes its dates.
 *
 * A period is a calendar month named `YYYY-MM`. Its currency is the one its
 * entries were kept in: the lev before the euro changeover on 2026-01-01, the
 * euro from it. The database holds the same rule in a CHECK, so a period can
 * never be written in the wrong currency.
 *
 * A book's accounting policy is a timeline of approved revisions. The one in
 * force on a day is the approved revision with the latest `effectiveFrom` not
 * after that day; historical revisions are never superseded or rewritten, so
 * what applied to an old entry can always be read back.
 *
 * @module lib/erp/books
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from '@/lib/canonical-json';

/** The day Bulgaria's currency became the euro. */
export const EURO_CHANGEOVER_DATE = '2026-01-01';

/** The fixed conversion rate: 1 EUR = 1.95583 BGN. */
export const BGN_PER_EUR = '1.95583';

/** The one conversion rule a policy may name today. */
export const ERP_CONVERSION_RULE = 'BGN_EUR_FIXED/1';

/** The zone every book reads its dates in unless it names another. */
export const ERP_DEFAULT_TIME_ZONE = 'Europe/Sofia';

/**
 * Statutory retention, in years, of the records the tenant purge keeps (U21).
 * The purge retains them; no end-of-retention sweep exists yet, so they are
 * kept at least this long and in practice until one is decided.
 */
export const ERP_STATUTORY_RETENTION_YEARS = {
    /** Accounting registers, statements and tax documents. */
    ACCOUNTING: 10,
    /** Payroll records. */
    PAYROLL: 50,
} as const;

const PERIOD_CODE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Whether a string is a `YYYY-MM` period code. */
export function isPeriodCode(value: unknown): value is string {
    return typeof value === 'string' && PERIOD_CODE.test(value);
}

/** Whether a string is a real calendar day `YYYY-MM-DD`. */
export function isCalendarDay(value: unknown): value is string {
    if (typeof value !== 'string') return false;
    const m = DAY.exec(value);
    if (!m) return false;
    const d = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** A `YYYY-MM-DD` day as the UTC midnight Prisma stores a `@db.Date` as. */
export function dayAsDate(day: string): Date {
    return new Date(`${day}T00:00:00.000Z`);
}

/** A stored `@db.Date` as its `YYYY-MM-DD` day. */
export function dateAsDay(date: Date): string {
    return date.toISOString().slice(0, 10);
}

export interface PeriodBounds {
    readonly periodCode: string;
    readonly startsOn: string;
    readonly endsOn: string;
    readonly currency: 'BGN' | 'EUR';
}

/** The first and last day of a period and the currency it is kept in. */
export function periodBounds(periodCode: string): PeriodBounds {
    const m = PERIOD_CODE.exec(periodCode);
    if (!m) throw new Error(`not a period code: ${periodCode}`);
    const year = Number(m[1]);
    const month = Number(m[2]);
    const start = new Date(Date.UTC(year, month - 1, 1));
    const end = new Date(Date.UTC(year, month, 0));
    const startsOn = dateAsDay(start);
    return {
        periodCode,
        startsOn,
        endsOn: dateAsDay(end),
        currency: startsOn < EURO_CHANGEOVER_DATE ? 'BGN' : 'EUR',
    };
}

/** The period code containing a day. */
export function periodOfDay(day: string): string {
    return day.slice(0, 7);
}

/** The period after a period. */
export function nextPeriodCode(periodCode: string): string {
    const { endsOn } = periodBounds(periodCode);
    const next = new Date(dayAsDate(endsOn).getTime() + 24 * 60 * 60 * 1000);
    return dateAsDay(next).slice(0, 7);
}

/** One numbering series of a document kind. */
export interface DocumentSeries {
    readonly documentKind: string;
    /** Up to 10 upper-case letters or digits, may be empty. */
    readonly prefix: string;
    /** The next number the series hands out, 1 or more. */
    readonly nextNumber: number;
}

/** The canonical content of a policy revision, as hashed. */
export interface PolicyContent {
    readonly bookId: string;
    readonly revision: number;
    readonly effectiveFrom: string;
    readonly vatStatus: 'REGISTERED' | 'NOT_REGISTERED';
    readonly conversionRule: string;
    readonly documentSeries: readonly DocumentSeries[];
    readonly timeZone: string;
}

/** Series sorted by document kind, so one set of series has one hash. */
export function sortSeries(series: readonly DocumentSeries[]): DocumentSeries[] {
    return [...series]
        .map((s) => ({ documentKind: s.documentKind, prefix: s.prefix, nextNumber: s.nextNumber }))
        .sort((a, b) => (a.documentKind < b.documentKind ? -1 : a.documentKind > b.documentKind ? 1 : 0));
}

/** SHA-256 hex of a policy revision's canonical content. */
export function policyContentHash(content: PolicyContent): string {
    const canonical = canonicalJson({
        domain: 'inflect-erp-accounting-policy/1',
        bookId: content.bookId,
        revision: content.revision,
        effectiveFrom: content.effectiveFrom,
        vatStatus: content.vatStatus,
        conversionRule: content.conversionRule,
        documentSeries: sortSeries(content.documentSeries),
        timeZone: content.timeZone,
    });
    return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/** What the timeline needs of a revision. */
export interface PolicyOnTimeline {
    readonly id: string;
    readonly status: string;
    readonly effectiveFrom: string;
}

/**
 * The approved revision in force on a day: the latest `effectiveFrom` not
 * after it. `null` when the book had no approved policy yet on that day.
 */
export function policyInForce<T extends PolicyOnTimeline>(policies: readonly T[], day: string): T | null {
    let best: T | null = null;
    for (const p of policies) {
        if (p.status !== 'APPROVED' || p.effectiveFrom > day) continue;
        if (!best || p.effectiveFrom > best.effectiveFrom) best = p;
    }
    return best;
}

/** Whether an IANA zone name is one this runtime knows. */
export function isKnownTimeZone(zone: unknown): zone is string {
    if (typeof zone !== 'string' || zone.length < 3 || zone.length > 64) return false;
    try {
        new Intl.DateTimeFormat('en', { timeZone: zone });
        return true;
    } catch {
        return false;
    }
}

/**
 * A minor-unit amount in the lev as euro minor units, under the fixed rate,
 * rounded half away from zero. BigInt only, never a float.
 */
export function bgnMinorToEurMinor(bgnMinor: bigint): bigint {
    // eur = bgn / 1.95583 = bgn * 100000 / 195583
    const zero = BigInt(0);
    const one = BigInt(1);
    const num = bgnMinor * BigInt(100000);
    const den = BigInt(195583);
    const q = num / den;
    const r = num % den;
    const twice = (r < zero ? -r : r) * BigInt(2);
    if (twice >= den) return num < zero ? q - one : q + one;
    return q;
}
