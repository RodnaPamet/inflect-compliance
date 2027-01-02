/**
 * Client-side helpers of the corporate tax screen (Inflect Business P19): the
 * paths it reads, what a person should do next, which lines are worth
 * showing, the words each code stands for, and a reader for the schedule an
 * approved packet froze.
 *
 * Client-safe: every server name here is a type. Never import `schedule.ts`
 * or a usecase value into this file: they load server code.
 */
import type { estimateErpCorporateTax } from '@/app-layer/usecases/erp/cit/estimate';
import type { getErpCitYear } from '@/app-layer/usecases/erp/cit/year';
import type { FilingFinding } from '../filing/contract';
import { minorAsText } from '../ledger';
import type { Wire } from '../ledger-ui';
import { CIT_CONTENT_CONTRACT, CIT_CONTENT_CONTRACT_1, CIT_FINDING_CODES, entryMinor, factMinor, type CitContent, type CitFindingCode, type CitRow, type CitRowSource } from './contract';

// ─── What the API returns, as the browser holds it ────────────────────────

type Read<F extends (...args: never[]) => unknown> = Wire<Awaited<ReturnType<F>>>;
export type CitYearWire = Read<typeof getErpCitYear>;
export type CitEntryWire = CitYearWire['entries'][number];
export type CitReadingWire = CitYearWire['reading'];
export type CitComputedWire = Extract<CitReadingWire, { unavailable: null }>;
export type CitComputationWire = CitComputedWire['computation'];
/** What an approved packet keeps of a computation: everything but its findings. */
export type CitFiguresWire = Omit<CitComputationWire, 'findings'>;
export type CitEstimateWire = Read<typeof estimateErpCorporateTax>;

/** The reading when the year could be computed, else null. */
export const citComputed = (year: CitYearWire | null): CitComputedWire | null => (year && year.reading.unavailable === null ? year.reading : null);

// ─── The page's views and paths ───────────────────────────────────────────

export const CIT_VIEWS = ['computation', 'amounts', 'facts', 'packets'] as const;
export type CitView = (typeof CIT_VIEWS)[number];
export const citViewOf = (value: string | null | undefined): CitView => CIT_VIEWS.find((v) => v === value) ?? 'computation';

export const CIT_ROOT = '/erp/filings/corporate-tax';
const yearQuery = (bookId: string, year: string) => `?${new URLSearchParams({ bookId, taxYear: year }).toString()}`;
export const citYearPath = (bookId: string, year: string) => `${CIT_ROOT}${yearQuery(bookId, year)}`;
export const citEstimatePath = (bookId: string, year: string) => `${CIT_ROOT}/estimate${yearQuery(bookId, year)}`;
export const citFactsPath = `${CIT_ROOT}/facts`;
export const citProfilePath = `${CIT_ROOT}/profile`;
export const citEntriesPath = `${CIT_ROOT}/entries`;
export const citRemovePath = (entryId: string) => `${CIT_ROOT}/entries/${encodeURIComponent(entryId)}/remove`;

// ─── What a person does next ──────────────────────────────────────────────

/**
 * NO_RULES: another year. MONTHS: close them. FACTS: state them. BLOCKERS: the
 * findings say what. BOOK: the tax goes on December before it is locked. LOCK:
 * nothing left to book. PREPARE: the filing packet.
 */
export const CIT_STEPS = ['NO_RULES', 'MONTHS', 'FACTS', 'BLOCKERS', 'BOOK', 'LOCK', 'PREPARE'] as const;
export type CitStep = (typeof CIT_STEPS)[number];

export function citStepOf(year: CitYearWire): CitStep {
    const { reading } = year;
    if (reading.unavailable === 'ERP_FILING_NO_RULES') return 'NO_RULES';
    // Facts can be stated at any time, but no figure shows before the months are closed.
    if (reading.unavailable !== null) return 'MONTHS';
    if (!year.facts) return 'FACTS';
    if (reading.findings.some((f) => f.severity === 'BLOCKER')) return 'BLOCKERS';
    if (reading.basis === 'LOCKED') return 'PREPARE';
    return reading.computation.taxDueMinor === reading.close.bookedTaxMinor ? 'LOCK' : 'BOOK';
}

// ─── Lines of the return ──────────────────────────────────────────────────

/** Shown even at zero, so the path from the result to the tax has no gap. */
const ALWAYS = ['0100', '0200', '0700', '0800', '1400', '1700', '1800'];
/** One line of each pair carries the figure; with neither, the first says zero. */
const PAIRS = [['0310', '0320'], ['1210', '1220'], ['1910', '1920']] as const;
const TOTALS = new Set(['0310', '0320', '0610', '0620', '0700', '0800', '1210', '1220', '1700', '1910', '1920']);

export const isCitTotal = (code: string) => TOTALS.has(code);

/** A line at zero is left out unless somebody stated that zero. */
export function citRowsShown<T extends Pick<CitRow, 'code' | 'amountMinor' | 'sources'>>(rows: readonly T[], all: boolean): T[] {
    if (all) return [...rows];
    const filled = new Set(rows.filter((r) => r.amountMinor !== '0' || r.sources.some((s) => s.kind === 'ENTRY')).map((r) => r.code));
    const kept = new Set([...ALWAYS, ...PAIRS.filter((p) => !p.some((c) => filled.has(c))).map((p) => p[0])]);
    return rows.filter((r) => filled.has(r.code) || kept.has(r.code));
}

export const CIT_COLUMNS = ['HEAD', 'INCREASE', 'DECREASE', 'TAIL'] as const satisfies ReadonlyArray<CitRow['column']>;

/** The words of a line's source, by kind and what it is about. */
export const CIT_SOURCES = [
    'LEDGER_INCOME', 'LEDGER_SALES', 'LEDGER_EXPENSE', 'BOOK_DEPRECIATION', 'DISPOSALS_CARRYING', 'IMPAIRMENTS', 'TAX_DEPRECIATION', 'DISPOSALS_TAX_VALUE',
    'FACTS', 'RESULT', 'DONATIONS', 'ROWS_1_TO_5', 'THIN_CAPITALISATION', 'INTEREST_LIMIT', 'LOSSES', 'INCREASES', 'DECREASES', 'ROWS_6_TO_11', 'RATE',
    'ROWS_14_TO_16', 'ROWS_17_AND_18', 'ADVANCES_TOO_LOW',
] as const;
export type CitSourceWord = (typeof CIT_SOURCES)[number];
const LEDGER_WORDS: Readonly<Record<string, CitSourceWord>> = { 'PL.1-PL.5': 'LEDGER_INCOME', 'PL.1': 'LEDGER_SALES', 'PL.10-PL.16': 'LEDGER_EXPENSE' };

export function citSourceKey(source: Pick<CitRowSource, 'kind' | 'about'>): CitSourceWord | 'generic' {
    if (source.kind === 'LEDGER') return LEDGER_WORDS[source.about] ?? 'generic';
    if (source.kind === 'FACTS') return 'FACTS';
    if (source.kind === 'RULE' && source.about === '0100-0200') return 'RESULT';
    return CIT_SOURCES.find((s) => s === source.about) ?? 'generic';
}

// ─── Findings ─────────────────────────────────────────────────────────────

export const citFindingKey = (code: string): CitFindingCode | 'generic' => CIT_FINDING_CODES.find((c) => c === code) ?? 'generic';

/** Where a finding is put right. */
export type CitPlace = 'facts' | 'amounts' | 'close' | 'assets' | 'statements' | 'yearEnd';
export const CIT_PLACES = ['facts', 'amounts', 'close', 'assets', 'statements', 'yearEnd'] as const satisfies readonly CitPlace[];
const PLACES: Readonly<Partial<Record<CitFindingCode, CitPlace>>> = {
    CIT_FACTS_MISSING: 'facts', CIT_ACTIVITY_CONTRADICTED: 'facts', CIT_LOSS_ELECTION_MISSING: 'facts', CIT_INTEREST_NOT_STATED: 'facts',
    CIT_ADVANCE_REGIME_MISSING: 'facts', CIT_OVERPAID_USE_MISSING: 'facts',
    CIT_CREDIT_ABOVE_TAX: 'amounts', CIT_REDUCTION_ABOVE_TAX: 'amounts', CIT_ADVANCES_NOT_STATED: 'amounts', CIT_LOSS_EXPIRED: 'amounts',
    CIT_LOSS_DIFFERS_FROM_PRIOR: 'amounts',
    CIT_RESULT_NOT_FROZEN: 'close', CIT_BOOKED_TAX_DIFFERS: 'close', CIT_DEFERRED_TAX: 'close', CIT_TAX_LEFT_OUT: 'close',
    CIT_TAX_DEPRECIATION_DUE: 'assets', CIT_DEPRECIATION_OUTSIDE_REGISTER: 'assets', CIT_DISPOSAL_MONTH_CHARGED: 'assets', CIT_TAX_PLAN_GOES_ON: 'amounts', CIT_CAR_RATE: 'assets',
    CIT_STATEMENTS_NOT_APPROVED: 'statements', CIT_STATEMENTS_TO_CORRECT: 'statements',
    CIT_PROFILE_MISSING: 'facts', CIT_REFUND_ACCOUNT_MISSING: 'facts',
    CIT_ACTIVITY_REPORT_NOT_FILED: 'yearEnd', CIT_ACTIVITY_REPORT_TO_CORRECT: 'yearEnd',
};
export const citFindingPlace = (code: string): CitPlace | null => (Object.hasOwn(PLACES, code) ? (PLACES[code as CitFindingCode] ?? null) : null);

export const citFindingsSorted = <T extends Pick<FilingFinding, 'severity'>>(findings: readonly T[]): T[] =>
    [...findings].sort((a, b) => Number(a.severity !== 'BLOCKER') - Number(b.severity !== 'BLOCKER'));

// ─── What a person types ──────────────────────────────────────────────────

/** An amount as a Bulgarian or an English reader writes it, in the API's spelling. */
export const citAmountInput = (text: string) => text.trim().replace(/\s+/g, '').replace(',', '.');
/** An amount of an entry: above zero, or zero on a line where zero is an answer. */
export const isCitAmount = (text: string, zeroAnswers = false) => entryMinor(citAmountInput(text), zeroAnswers) !== null;
/** A stated figure: zero is an answer. */
export const isCitFigure = (text: string, signed = false) => factMinor(citAmountInput(text), signed) !== null;
/** A stored figure as the form shows it. */
export const citFigureText = (minor: string | null | undefined) => (minor == null ? '' : minorAsText(BigInt(minor)));
/** The years a loss may be from, newest first: the longest term is ten years. */
export const citLossYears = (taxYear: number) => Array.from({ length: 10 }, (_, i) => String(taxYear - 1 - i));
export const CIT_MONTHS = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12'] as const;
/** The parts next year's advances are paid in. */
export const CIT_ADVANCE_PARTS = [...CIT_MONTHS, 'Q1', 'Q2', 'Q3'] as const;

// ─── Refusals ─────────────────────────────────────────────────────────────

/** Every refusal the page has a sentence for (`refusal.<code>`). */
export const CIT_REFUSALS = [
    'ERP_STALE_VERSION', 'ERP_COMMAND_REUSED', 'ERP_FIELD_INVALID', 'ERP_PERSON_REQUIRED', 'ERP_SECRET_REFUSED', 'ERP_BOOK_ARCHIVED', 'ERP_FILING_NO_RULES',
    'ERP_CIT_TOO_OLD', 'ERP_CIT_ROW_UNKNOWN', 'ERP_CIT_ROW_AUTOMATIC', 'ERP_CIT_EXPLANATION_NEEDED', 'ERP_CIT_ENTRY_EXISTS', 'ERP_CIT_ENTRY_REMOVED',
    'ERP_CIT_TOO_MANY_ENTRIES', 'ERP_CIT_MONTHS_NOT_CLOSED', 'ERP_CIT_YEAR_LOCKED', 'ERP_CIT_YEAR_NOT_LOCKED', 'ERP_ASSET_REGISTER_TOO_LARGE', 'NO_ANSWER',
] as const;
export const citRefusalKey = (reason: string | null | undefined) => CIT_REFUSALS.find((r) => r === reason) ?? 'generic';
/** The fields a refusal may name (`field.<name>`). */
export const CIT_REFUSED_FIELDS = ['entryCode', 'amount', 'used', 'occurredOn', 'proofRef', 'proofSha256', 'explanation', 'formedInYear'] as const;

// ─── The schedule an approved packet holds ────────────────────────────────

/** Parts of the return a schedule leaves out (`notIncluded.<code>`): the server's list, and what older schedules left out. */
export const CIT_LEFT_OUT = [
    'ROW_1300', 'ROWS_2200_TO_2500', 'ROWS_2610_TO_2650', 'TAXES_ON_EXPENSES', 'ANNEX_1011', 'ANNEX_1012', 'ANNEX_1013', 'STATISTICS', 'PART_VI', 'PART_VII', 'PART_IX', 'PART_X',
] as const;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string';
const isMinor = (v: unknown): v is string => isText(v) && /^-?\d{1,30}$/.test(v);
const isList = (v: unknown, one: (item: unknown) => boolean): boolean => Array.isArray(v) && v.every(one);
const isTextOrNull = (v: unknown) => v === null || isText(v);
const holds = (v: unknown, shape: Readonly<Record<string, (field: unknown) => boolean>>): boolean => isRecord(v) && Object.entries(shape).every(([key, ok]) => ok(v[key]));

const isSource = (v: unknown) => holds(v, { kind: isText, about: isText, amountMinor: isMinor });
const isRow = (v: unknown) =>
    holds(v, {
        code: isText, number: isText, label: isText, article: isTextOrNull, parent: isTextOrNull, amountMinor: isMinor,
        column: (c) => CIT_COLUMNS.some((known) => known === c), sources: (s) => isList(s, isSource),
    });
const isLoss = (v: unknown) =>
    holds(v, { year: Number.isInteger, openingMinor: isMinor, usedMinor: isMinor, leftMinor: isMinor, lastYear: (y) => y === null || Number.isInteger(y), state: isText });
const isCheck = (v: unknown) =>
    v === null || holds(v, { regime: isText, taxMinor: isMinor, determinedMinor: isMinor, excessMinor: isMinor, interestFrom: isText, interestTo: isText, interestDays: Number.isInteger });
const isNext = (v: unknown) =>
    v === null ||
    holds(v, {
        year: Number.isInteger, regime: isText, why: isText, declareFrom: isText, declareBy: isText, changeBy: isText,
        instalments: (list) => isList(list, (i) => holds(i, { part: isText, dueDay: isText, amountMinor: isMinor })),
    });
const isExpenseTaxes = (v: unknown) =>
    v === undefined || v === null ||
    holds(v, { totalMinor: isMinor, lines: (l) => isList(l, (x) => holds(x, { kind: isText, article: isText, baseMinor: isMinor, taxMinor: isMinor, rateBp: Number.isInteger })) });
const isFigures = (v: unknown) =>
    holds(v, {
        rows: (r) => isList(r, isRow), accountingResultMinor: isMinor, taxResultMinor: isMinor, taxDueMinor: isMinor, advancesMinor: isMinor, balanceMinor: isMinor,
        losses: (l) => holds(l, { deductedMinor: isMinor, capMinor: isMinor, years: (y) => isList(y, isLoss) }), advanceCheck: isCheck, nextAdvances: isNext, expenseTaxes: isExpenseTaxes,
    });
const isClose = (v: unknown) => holds(v, { basis: isText, bookedTaxMinor: isMinor });
const isForm = (v: unknown) => holds(v, { number: isText, year: Number.isInteger, published: (p) => typeof p === 'boolean', rowNumbersOf: Number.isInteger });

/** The frozen schedule, or null when this build does not know its version or shape. Never a guess at half a schedule. */
export function readCitContent(content: unknown): CitContent | null {
    const known = holds(content, {
        contract: (c) => c === CIT_CONTENT_CONTRACT || c === CIT_CONTENT_CONTRACT_1, bookCode: isText, entity: isText, taxYear: Number.isInteger, currency: isText, ruleset: isText,
        form: isForm, close: isClose, computation: isFigures, notIncluded: (n) => isList(n, isText),
    });
    return known ? (content as CitContent) : null;
}
