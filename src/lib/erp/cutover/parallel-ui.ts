/**
 * Client-side helpers of the trial-month screens (Inflect Business P27.2):
 * the API paths, what the reads return as the browser holds it, how a line
 * and its amount read, which measures an exercise asks for, and the refusals
 * the pages have a sentence for.
 *
 * Client-safe: the only server names here are types.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { listErpDrills } from '@/app-layer/usecases/erp/cutover/drills';
import type { listErpParallelCertificates } from '@/app-layer/usecases/erp/cutover/parallel-certificate';
import type { ParallelWaitCode } from '@/app-layer/usecases/erp/cutover/parallel-checks';
import type { getErpParallelRun, listErpParallelRuns } from '@/app-layer/usecases/erp/cutover/parallel-runs';
import type { readErpRehearsal } from '@/app-layer/usecases/erp/cutover/rehearsal';
import { closeAmountInput, closeMoney } from '../close/close-ui';
import { minorAsText } from '../ledger';
import { ERP_LEDGER_PAGE_SIZE, type Wire } from '../ledger-ui';
import { ERP_DRILL_KINDS, ERP_FILING_DRILL_KINDS, type ErpDrillKind, type ErpDrillOutcome } from './drills';
import {
    isPayrollCheck, isRounding, PARALLEL_ABANDON_CODES, PARALLEL_CAUSES, parallelAmount, parallelLineCodes, parseParallelCertificate,
    type ParallelCause, type ParallelCertificate, type ParallelCheckKind,
} from './parallel';

// ─── What the API returns, as the browser holds it ────────────────────────

export type RehearsalWire = Wire<Awaited<ReturnType<typeof readErpRehearsal>>>;
export type ParallelRunsWire = Wire<Awaited<ReturnType<typeof listErpParallelRuns>>>;
export type ParallelRunRow = ParallelRunsWire['runs'][number];
export type ParallelRunWire = Wire<Awaited<ReturnType<typeof getErpParallelRun>>>;
export type ParallelCheckWire = ParallelRunWire['checks'][number];
export type ParallelVarianceWire = ParallelCheckWire['variances'][number];
export type CertificatesWire = Wire<Awaited<ReturnType<typeof listErpParallelCertificates>>>;
export type CertificateRow = CertificatesWire['certificates'][number];
export type DrillsWire = Wire<Awaited<ReturnType<typeof listErpDrills>>>;
export type DrillRow = DrillsWire['drills'][number];

// ─── Views and paths ──────────────────────────────────────────────────────

export const PARALLEL_VIEWS = ['months', 'certificates', 'exercises'] as const;
export type ParallelView = (typeof PARALLEL_VIEWS)[number];
export const parallelViewOf = (value: string | null | undefined): ParallelView => PARALLEL_VIEWS.find((v) => v === value) ?? 'months';

const bookBase = (bookId: string) => `/erp/books/${encodeURIComponent(bookId)}`;
export const REHEARSAL_PATH = '/erp/rehearsal';
export const parallelRunsPath = (bookId: string) => `${bookBase(bookId)}/parallel-runs`;
export const parallelRunsRead = (bookId: string) => `${parallelRunsPath(bookId)}?limit=${ERP_LEDGER_PAGE_SIZE}`;
export const certificatesPath = (bookId: string) => `${bookBase(bookId)}/parallel-certificates`;
export const drillsPath = (bookId: string) => `${bookBase(bookId)}/drills`;
export const drillsRead = (bookId: string) => `${drillsPath(bookId)}?limit=${ERP_LEDGER_PAGE_SIZE}`;
export const drillReviewPath = (drillId: string) => `/erp/drills/${encodeURIComponent(drillId)}/review`;
export const parallelRunPath = (runId: string) => `/erp/parallel-runs/${encodeURIComponent(runId)}`;
export const parallelRunHref = (tenantSlug: string, runId: string) => `/t/${tenantSlug}/erp/parallel/${encodeURIComponent(runId)}`;

// ─── States ───────────────────────────────────────────────────────────────

export const PARALLEL_RUN_VARIANT = { OPEN: 'info', SIGNED_OFF: 'success', ABANDONED: 'neutral' } as const satisfies Record<ParallelRunRow['runStatus'], StatusBadgeVariant>;

/** Where one comparison stands: not made, both sides agree, differences left to explain, or every one explained. */
export type ParallelCheckState = 'MISSING' | 'MATCHES' | 'DIFFERS' | 'EXPLAINED';
export const PARALLEL_CHECK_VARIANT: Readonly<Record<ParallelCheckState, StatusBadgeVariant>> = { MISSING: 'neutral', MATCHES: 'success', DIFFERS: 'warning', EXPLAINED: 'success' };
export const openVariances = (check: Pick<ParallelCheckWire, 'variances'>): number => check.variances.filter((v) => v.varianceStatus === 'OPEN').length;
export function parallelCheckState(check: Pick<ParallelCheckWire, 'variances' | 'checkResult'> | undefined): ParallelCheckState {
    if (!check) return 'MISSING';
    if (check.checkResult === 'MATCHES') return 'MATCHES';
    return openVariances(check) > 0 ? 'DIFFERS' : 'EXPLAINED';
}

export const DRILL_OUTCOME_VARIANT: Readonly<Record<ErpDrillOutcome, StatusBadgeVariant>> = { PASSED: 'success', FAILED: 'error' };
/** What the review said; null waits for one. */
export type DrillReviewState = 'WAITS' | 'CONFIRMED' | 'REFUSED';
export const DRILL_REVIEW_VARIANT: Readonly<Record<DrillReviewState, StatusBadgeVariant>> = { WAITS: 'info', CONFIRMED: 'success', REFUSED: 'neutral' };
export const drillReviewState = (d: Pick<DrillRow, 'reviewOutcome'>): DrillReviewState =>
    d.reviewOutcome === null ? 'WAITS' : d.reviewOutcome === 'CONFIRMED' ? 'CONFIRMED' : 'REFUSED';

/** The exercises asked of every company; the others are asked where ERP files its declarations. */
export const OPERATING_DRILL_KINDS: readonly ErpDrillKind[] = ERP_DRILL_KINDS.filter((k) => !(ERP_FILING_DRILL_KINDS as readonly string[]).includes(k));
/** Every exercise, the ones asked of every company first. */
export const DRILL_KINDS_IN_ORDER: readonly ErpDrillKind[] = [...OPERATING_DRILL_KINDS, ...ERP_FILING_DRILL_KINDS];

/** Where a company stands with one kind of exercise. Only one that passed and was confirmed counts. */
export type DrillKindState = 'CONFIRMED' | 'WAITS' | 'FAILED' | 'REFUSED' | 'NOT_DONE';
export const DRILL_KIND_VARIANT: Readonly<Record<DrillKindState, StatusBadgeVariant>> = { CONFIRMED: 'success', WAITS: 'info', FAILED: 'error', REFUSED: 'warning', NOT_DONE: 'neutral' };
/** `drills` newest first, as the API gives them. */
export function drillKindState(kind: ErpDrillKind, view: Pick<DrillsWire, 'drills' | 'standing'>): DrillKindState {
    if (view.standing[kind]) return 'CONFIRMED';
    const newest = view.drills.find((d) => d.drillKind === kind);
    if (!newest) return 'NOT_DONE';
    if (newest.drillOutcome === 'FAILED') return 'FAILED';
    return newest.reviewOutcome === null ? 'WAITS' : 'REFUSED';
}

// ─── Lines ────────────────────────────────────────────────────────────────

type Translate = (key: string, values?: Record<string, unknown>) => string;

/** The lines that have a name of their own, by the code with its dot written as `_`. */
export const PARALLEL_NAMED_LINES = [
    'VOIDED_COUNT', 'PEOPLE_COUNT', 'NET_PAY', 'INCOME_TAX', 'STATE_INSURANCE', 'SUPPLEMENTARY_PENSION', 'PROFESSIONAL_PENSION', 'HEALTH_INSURANCE', 'NET_DEDUCTIONS', 'VOUCHER_TAX',
    'TURNOVER_DEBIT', 'TURNOVER_CREDIT', 'COEFFICIENT_BP', 'CLOSING_DEBIT', 'CLOSING_CREDIT', 'RESULT_BEFORE_TAX',
] as const;
export const PARALLEL_DOCUMENTS = ['INVOICE', 'DEBIT_NOTE', 'CREDIT_NOTE', 'BILL'] as const;
export const PARALLEL_PARTS = ['COUNT', 'NET', 'VAT', 'GROSS'] as const;

/** `USD.INVOICE.NET` as its currency and the line without it. */
function currencyOf(code: string): { currency: string | null; bare: string } {
    const own = /^([A-Z]{3})\.(.+)$/.exec(code);
    return own && own[1] !== 'BOX' ? { currency: own[1], bare: own[2] } : { currency: null, bare: code };
}

/** A line in words. An account reads as its code: the reader knows it by that. */
export function parallelLineName(t: Translate, code: string): string {
    const { currency, bare } = currencyOf(code);
    const [head, tail] = bare.split('.');
    let name = bare;
    if (head === 'BOX') name = t('erp.parallel.line.BOX', { box: tail });
    else if ((PARALLEL_DOCUMENTS as readonly string[]).includes(head)) name = t(`erp.parallel.document.${head}`, { part: t(`erp.parallel.part.${tail}`) });
    else if ((PARALLEL_NAMED_LINES as readonly string[]).includes(bare.replace('.', '_'))) name = t(`erp.parallel.line.${bare.replace('.', '_')}`);
    return currency ? `${currency} · ${name}` : name;
}

/** An amount of a line as the pages print it: a count as it is, the VAT coefficient with four places, money in its currency. */
export function parallelLineText(code: string, amount: string, locale: string): string {
    if (code.endsWith('.COUNT')) return amount;
    if (code.endsWith('.BP')) return (Number(amount) / 10_000).toFixed(4);
    return closeMoney(amount, currencyOf(code).currency ?? 'EUR', locale);
}

/** What a person typed for a line as the figure the API takes, or null when it is not one. */
export function formerFigure(code: string, typed: string): string | null {
    const text = closeAmountInput(typed);
    if (code.endsWith('.BP')) return /^(0(\.[0-9]{1,4})?|1(\.0{1,4})?)$/.test(text) ? String(Math.round(Number(text) * 10_000)) : null;
    return parallelAmount(code, text) === null ? null : text;
}

/** A kept amount as a person would type it, so a figure that was given once is not asked for again. */
export function typedFigure(code: string, amount: string): string {
    if (code.endsWith('.COUNT')) return amount;
    return code.endsWith('.BP') ? (Number(amount) / 10_000).toFixed(4) : minorAsText(BigInt(amount));
}

/** The lines the dialog asks for: the ones the check always has, then the same documents in each other currency. */
export function linesToAsk(kind: ParallelCheckKind, currencies: readonly string[]): string[] {
    const codes = parallelLineCodes(kind);
    return [...codes, ...currencies.flatMap((c) => codes.filter((code) => code !== 'VOIDED.COUNT').map((code) => `${c}.${code}`))];
}
export const hasCurrencyLines = (kind: ParallelCheckKind): boolean => kind === 'SALES' || kind === 'PURCHASES';

/** What the former system's side of a check holds; nothing for pay, which is not kept. */
export const formerLinesOf = (check: Pick<ParallelCheckWire, 'formerFiguresJson'> | undefined): Array<{ lineCode: string; amount: string }> => linesIn(check?.formerFiguresJson);

/** The other currencies a side names, in order. */
export const currenciesIn = (codes: readonly string[]): string[] => [...new Set(codes.flatMap((c) => currencyOf(c).currency ?? []))].sort();

export interface ComparedLine {
    lineCode: string;
    former: string | null;
    erp: string | null;
    /** ERP less the former system; null where one side does not name the line. */
    difference: string | null;
}

const linesIn = (side: unknown): Array<{ lineCode: string; amount: string }> => {
    const lines = side && typeof side === 'object' ? (side as { lines?: unknown }).lines : null;
    return Array.isArray(lines) ? (lines as Array<{ lineCode: string; amount: string }>) : [];
};

/** Both sides of a check line by line, the check's own lines first. Null for pay, whose amounts are not kept. */
export function comparedLines(check: Pick<ParallelCheckWire, 'checkKind' | 'formerFiguresJson' | 'erpFiguresJson'>): ComparedLine[] | null {
    const kind = check.checkKind as ParallelCheckKind;
    if (isPayrollCheck(kind)) return null;
    const [former, erp] = [check.formerFiguresJson, check.erpFiguresJson].map((side) => new Map(linesIn(side).map((l) => [l.lineCode, l.amount])));
    const known = parallelLineCodes(kind);
    const others = [...new Set([...former.keys(), ...erp.keys()])].filter((c) => !known.includes(c)).sort();
    return [...known, ...others].map((lineCode) => {
        const [a, b] = [former.get(lineCode) ?? null, erp.get(lineCode) ?? null];
        return { lineCode, former: a, erp: b, difference: a !== null && b !== null ? (BigInt(b) - BigInt(a)).toString() : null };
    });
}

/** How many lines a check compared, as it says itself. */
export const linesComparedOf = (check: Pick<ParallelCheckWire, 'erpFiguresJson'>): number => {
    const n = (check.erpFiguresJson as { linesCompared?: unknown } | null)?.linesCompared;
    return typeof n === 'number' ? n : 0;
};

/** The causes a difference may have. Rounding is offered only for one cent on a line of money that is kept. */
export const causesFor = (v: Pick<ParallelVarianceWire, 'lineCode' | 'differenceAmount'>): ParallelCause[] =>
    PARALLEL_CAUSES.filter((c) => c !== 'ROUNDING' || isRounding(v.lineCode, v.differenceAmount));
export { PARALLEL_ABANDON_CODES };

// ─── What a sign-off waits for ────────────────────────────────────────────

export type SignOffWait =
    | { readonly code: 'MISSING' | 'UNEXPLAINED'; readonly kinds: readonly ParallelCheckKind[] }
    | { readonly code: 'SECOND_NOT_SEPARATE' | 'MONTH_NOT_LOCKED' | 'NEEDS_ANOTHER' };

/** Everything still missing, in the order it is done. */
export function signOffWaits(view: Pick<ParallelRunWire, 'gaps' | 'monthLocked' | 'needsAnother'>): SignOffWait[] {
    const { gaps } = view;
    return [
        ...(gaps.missing.length > 0 ? [{ code: 'MISSING', kinds: gaps.missing } as const] : []),
        ...(gaps.unexplained.length > 0 ? [{ code: 'UNEXPLAINED', kinds: gaps.unexplained } as const] : []),
        ...(gaps.secondNotSeparate ? [{ code: 'SECOND_NOT_SEPARATE' } as const] : []),
        ...(view.monthLocked ? [] : [{ code: 'MONTH_NOT_LOCKED' } as const]),
        ...(view.needsAnother ? [{ code: 'NEEDS_ANOTHER' } as const] : []),
    ];
}

// ─── The certificate file ─────────────────────────────────────────────────

export interface CertificateFile {
    certificate: ParallelCertificate;
    certificateHash: string;
    seal: string;
}

/** The downloaded file, or null when this is something else. Whether it is genuine only the server can say. */
export function readCertificateFile(content: string): CertificateFile | null {
    let v: unknown;
    try {
        v = JSON.parse(content);
    } catch {
        return null;
    }
    const { certificate, certificateHash, seal } = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
    const parsed = parseParallelCertificate(certificate);
    const isHash = (h: unknown): h is string => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h);
    return parsed && isHash(certificateHash) && isHash(seal) ? { certificate: parsed, certificateHash, seal } : null;
}

// ─── Exercises ────────────────────────────────────────────────────────────

/** What each exercise measures. The dialog asks for all of them, so a record always says how it went. */
export const DRILL_MEASURES = {
    RESTORE: ['MINUTES_TAKEN', 'ROWS_COMPARED', 'ROWS_DIFFERENT'],
    SECOND_WRITER: ['SECOND_WRITES_TRIED', 'SECOND_WRITES_REFUSED'],
    ROLLBACK: ['MINUTES_TAKEN', 'ROWS_COMPARED', 'ROWS_DIFFERENT'],
    CORRECTION: ['CORRECTIONS_TRIED', 'CORRECTIONS_RIGHT'],
    CAPACITY: ['DOCUMENTS_HANDLED', 'MINUTES_TAKEN', 'OTHER_WORK_SLOWER_PERCENT'],
    NAP_OUTAGE: ['FILINGS_TRIED', 'FILINGS_HELD', 'SENT_TWICE'],
    REJECTED_FILE: ['FILES_REJECTED', 'FILES_CORRECTED'],
    AUTHORIZED_FALLBACK: ['FILINGS_TRIED', 'FILINGS_BY_SUBSTITUTE'],
    DEADLINE_TIMEOUT: ['ANSWERS_MISSED', 'SENT_TWICE'],
    SIGNER_LOST: ['MINUTES_TAKEN', 'FILINGS_BY_SUBSTITUTE'],
} as const satisfies Record<ErpDrillKind, readonly string[]>;
export type DrillMeasure = (typeof DRILL_MEASURES)[ErpDrillKind][number];
export const DRILL_MEASURE_CODES: readonly DrillMeasure[] = [...new Set(Object.values(DRILL_MEASURES).flat())];
/** The label of a stored measure; one recorded another way has a general one. */
export const drillMeasureKey = (code: string): DrillMeasure | 'other' => DRILL_MEASURE_CODES.find((c) => c === code) ?? 'other';
/** A whole number, zero included, or null. */
export const wholeInput = (typed: string): number | null => (/^[0-9]{1,9}$/.test(typed.trim()) ? Number(typed.trim()) : null);

/** The moment a day and a local time name, or null when they name none. */
export function drillMoment(day: string, time: string): string | null {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{2}:\d{2}$/.test(time)) return null;
    const at = new Date(`${day}T${time}:00`);
    return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

/** Whether a moment is still to come. Asked when a form is sent, never while a page draws. */
export const isLaterThanNow = (moment: string): boolean => new Date(moment).getTime() > Date.now();

// ─── Refusals ─────────────────────────────────────────────────────────────

/** Every refusal the pages have a sentence for (`erp.parallel.refusal.<code>`). */
export const PARALLEL_REFUSALS = [
    'NO_ANSWER', 'ERP_STALE_VERSION', 'ERP_COMMAND_REUSED', 'ERP_FIELD_INVALID', 'ERP_SECRET_REFUSED', 'ERP_PERSON_REQUIRED', 'ERP_PAYROLL_VIEW_REQUIRED', 'ERP_BANK_VIEW_REQUIRED',
    'ERP_REHEARSAL_OWNER_ONLY', 'ERP_REHEARSAL_HAS_BOOKS',
    'ERP_PARALLEL_NO_FORMER_FIGURES', 'ERP_PARALLEL_NOT_NONE', 'ERP_PARALLEL_ERP_NOT_NONE', 'ERP_PARALLEL_LINE_MISSING', 'ERP_PARALLEL_LINE_UNKNOWN', 'ERP_PARALLEL_LINE_TWICE', 'ERP_PARALLEL_FIGURE_INVALID', 'ERP_PARALLEL_TOO_MANY_LINES',
    'ERP_PARALLEL_NOT_IN_SCOPE', 'ERP_PARALLEL_ERP_NOT_READY', 'ERP_PARALLEL_FIRST_PAYROLL_MISSING', 'ERP_PARALLEL_SECOND_NOT_SEPARATE', 'ERP_PARALLEL_TOO_MANY_CHECKS',
    'ERP_PARALLEL_CHECK_REPLACED', 'ERP_PARALLEL_ALREADY_EXPLAINED', 'ERP_PARALLEL_NOT_ROUNDING', 'ERP_PARALLEL_RUN_FINISHED', 'ERP_PARALLEL_RUN_EXISTS', 'ERP_PARALLEL_NEEDS_REHEARSAL',
    'ERP_PARALLEL_SELF_SIGNOFF', 'ERP_PARALLEL_INCOMPLETE', 'ERP_PARALLEL_UNEXPLAINED', 'ERP_PARALLEL_MONTH_NOT_LOCKED', 'ERP_PARALLEL_CHECK_STALE', 'ERP_PARALLEL_NOT_SIGNED_OFF',
    'ERP_PARALLEL_CERTIFICATE_INVALID', 'ERP_PARALLEL_LIVE_ONLY', 'ERP_PARALLEL_OTHER_COMPANY',
    'ERP_DRILL_MEASURES_INVALID', 'ERP_DRILL_REVIEWED', 'ERP_DRILL_SELF_REVIEW',
] as const;
export type ParallelRefusal = (typeof PARALLEL_REFUSALS)[number];
export const parallelRefusalKey = (reason: string | null | undefined): ParallelRefusal | 'generic' => PARALLEL_REFUSALS.find((r) => r === reason) ?? 'generic';

/** What ERP is waiting for when it cannot compare yet (`erp.parallel.waits.<code>`). */
export const PARALLEL_WAITS = {
    PAY_RUN_NOT_APPROVED: true, PAY_CORRECTION_NOT_APPROVED: true, STOCK_NOT_LIVE: true, STOCK_NOT_COSTED: true, OTHER_CURRENCY_MOVED: true, VAT_NOT_APPROVED: true,
    BANK_ACCOUNT_MISSING: true, BANK_STATEMENT_MISSING: true, BANK_NOT_RECONCILED: true, MONTH_NOT_LOCKED: true,
} as const satisfies Record<ParallelWaitCode, true>;

const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 20) : []);

/** A refusal in the reader's words, with the lines, comparisons or accounts it is about. Never a reason code. */
export function parallelRefusalText(t: Translate, reason: string | null, details: Readonly<Record<string, unknown>> | null): string {
    const waits = details?.waits;
    const said = reason === 'ERP_PARALLEL_ERP_NOT_READY' && typeof waits === 'string' && Object.hasOwn(PARALLEL_WAITS, waits)
        ? t(`erp.parallel.waits.${waits}`)
        : t(`erp.parallel.refusal.${parallelRefusalKey(reason)}`);
    const names = [
        ...texts(details?.lineCodes).map((code) => parallelLineName(t, code)),
        ...texts(details?.checkKinds).map((kind) => t(`erp.parallel.kind.${kind}`)),
        ...texts(details?.refs),
    ];
    return names.length > 0 ? `${said} ${t('erp.parallel.refusalNames', { names: names.join(', ') })}` : said;
}
