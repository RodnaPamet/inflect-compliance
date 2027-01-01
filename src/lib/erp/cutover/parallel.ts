/**
 * One month kept in the former system and in ERP side by side (Inflect
 * Business P27.2): which areas are compared, line by line, what a difference
 * may be explained with, and the certificate of a finished month. Pure, and
 * safe in the browser.
 *
 * Nothing is taken for a match. Where the lines of a check are known, both
 * sides state every one of them, a zero written out; where they are accounts,
 * every account either side names is compared, and one that a side leaves out
 * is a difference unless the other side holds zero there.
 */
import { ACCOUNT_CODE } from '../ledger';
import { isPeriodCode } from '../period-code';

export const PARALLEL_CHECK_KINDS = ['SALES', 'PURCHASES', 'PAYROLL', 'PAYROLL_SECOND', 'PAYROLL_CORRECTION', 'STOCK', 'TRIAL_BALANCE', 'VAT', 'BANK', 'CLOSE'] as const;
export type ParallelCheckKind = (typeof PARALLEL_CHECK_KINDS)[number];

export const PARALLEL_PAYROLL_KINDS = ['PAYROLL', 'PAYROLL_SECOND', 'PAYROLL_CORRECTION'] as const satisfies readonly ParallelCheckKind[];
export const isPayrollCheck = (kind: ParallelCheckKind): boolean => (PARALLEL_PAYROLL_KINDS as readonly string[]).includes(kind);

export const PARALLEL_CAUSES = ['TIMING', 'ROUNDING', 'FORMER_SYSTEM_ERROR', 'SETUP_CORRECTED', 'DIFFERENT_RULE', 'NOT_BROUGHT_OVER'] as const;
export type ParallelCause = (typeof PARALLEL_CAUSES)[number];

export const PARALLEL_ABANDON_CODES = ['WRONG_MONTH', 'SETUP_CHANGED', 'FORMER_FIGURES_WRONG', 'STARTED_BY_MISTAKE'] as const;

/** Where a run stands; the database holds the same list. */
export type ParallelRunStatus = 'OPEN' | 'SIGNED_OFF' | 'ABANDONED';

// ─── What a month has to compare ──────────────────────────────────────────

export interface ParallelScopeFacts {
    /** Somebody is employed in the month, or ERP has a pay run of it. */
    readonly payroll: boolean;
    readonly stock: boolean;
    readonly vat: boolean;
}

/** The kinds the month needs, in their order. Sales, purchases, the ledger, the bank and the close always count. */
export function parallelScope(f: ParallelScopeFacts): ParallelCheckKind[] {
    return PARALLEL_CHECK_KINDS.filter((k) => (isPayrollCheck(k) ? f.payroll : k === 'STOCK' ? f.stock : k === 'VAT' ? f.vat : true));
}

// ─── Lines ────────────────────────────────────────────────────────────────

/** An amount in whole cents, or a count, as text. */
export interface ParallelLine {
    readonly lineCode: string;
    readonly amount: string;
}

const MONEY_PARTS = ['COUNT', 'NET', 'VAT', 'GROSS'] as const;
const partsOf = (documents: readonly string[]) => documents.flatMap((d) => MONEY_PARTS.map((p) => `${d}.${p}`));

export const PARALLEL_VAT_BOXES = [
    '01', '20', '11', '21', '12', '22', '23', '13', '24', '14', '15', '16', '17', '18', '19', '30', '31', '41', '32', '42', '43',
    '40', '50', '60', '70', '71', '80', '81', '82',
] as const;
export const PARALLEL_LIABILITIES = ['NET_PAY', 'INCOME_TAX', 'STATE_INSURANCE', 'SUPPLEMENTARY_PENSION', 'PROFESSIONAL_PENSION', 'HEALTH_INSURANCE', 'NET_DEDUCTIONS'] as const;

const PAYROLL_LINES = ['PEOPLE.COUNT', ...PARALLEL_LIABILITIES];
/** Every line a side has to state, by kind. */
const REQUIRED: Record<ParallelCheckKind, readonly string[]> = {
    SALES: [...partsOf(['INVOICE', 'DEBIT_NOTE', 'CREDIT_NOTE']), 'VOIDED.COUNT'],
    PURCHASES: partsOf(['BILL']),
    PAYROLL: PAYROLL_LINES, PAYROLL_SECOND: PAYROLL_LINES, PAYROLL_CORRECTION: PAYROLL_LINES,
    STOCK: [],
    TRIAL_BALANCE: ['TURNOVER.DEBIT', 'TURNOVER.CREDIT'],
    VAT: [...PARALLEL_VAT_BOXES.map((b) => `BOX.${b}`), 'COEFFICIENT.BP'],
    BANK: [],
    CLOSE: ['CLOSING.DEBIT', 'CLOSING.CREDIT', 'RESULT_BEFORE_TAX'],
};
/** What payroll has only from January 2027: asked for, and a month of either side without it is one with none. */
const OPTIONAL: readonly string[] = ['VOUCHER_TAX'];
/** The kinds that also have one line per account code. */
const BY_ACCOUNT: readonly ParallelCheckKind[] = ['STOCK', 'TRIAL_BALANCE', 'BANK'];
/** The kinds whose documents in another currency have lines of their own, `USD.INVOICE.NET`. */
const BY_CURRENCY: readonly ParallelCheckKind[] = ['SALES', 'PURCHASES'];

export const parallelLineCodes = (kind: ParallelCheckKind): readonly string[] => (isPayrollCheck(kind) ? [...REQUIRED[kind], ...OPTIONAL] : REQUIRED[kind]);
export const parallelTakesAccounts = (kind: ParallelCheckKind): boolean => BY_ACCOUNT.includes(kind);

export function isParallelLine(kind: ParallelCheckKind, code: string): boolean {
    if (parallelLineCodes(kind).includes(code)) return true;
    if (BY_ACCOUNT.includes(kind)) return ACCOUNT_CODE.test(code);
    return BY_CURRENCY.includes(kind) && /^[A-Z]{3}\./.test(code) && code !== `${code.slice(0, 4)}VOIDED.COUNT` && REQUIRED[kind].includes(code.slice(4));
}

/** Whether a line is money in cents, not a count or a share. */
export const isMoneyLine = (code: string): boolean => !code.endsWith('.COUNT') && !code.endsWith('.BP');

export const PARALLEL_LINES_MAX = 2_100;

const MONEY = /^(-?)([0-9]{1,15})(?:\.([0-9]{1,2}))?$/;
const WHOLE = /^-?[0-9]{1,15}$/;

/** `1200.5` as `120050`, a count as it is, or null. A thousands separator is refused, never guessed. */
export function parallelAmount(code: string, figure: unknown): string | null {
    if (typeof figure !== 'string') return null;
    if (!isMoneyLine(code)) return WHOLE.test(figure) ? BigInt(figure).toString() : null;
    const m = MONEY.exec(figure);
    if (!m) return null;
    const minor = BigInt(m[2]) * BigInt(100) + BigInt((m[3] ?? '').padEnd(2, '0'));
    return (m[1] === '-' ? -minor : minor).toString();
}

export interface ParallelFigure {
    readonly lineCode: string;
    /** Decimal text for money, a whole number for a count. */
    readonly figure: string;
}

/** Rows pasted from a sheet, `code<tab or ;>amount`, a decimal comma read as a point. Null when a row is something else. */
export function pastedFigures(pasted: string): ParallelFigure[] | null {
    const rows = pasted.split(/\r?\n/).map((r) => r.trim()).filter((r) => r !== '').map((r) => r.split(/[\t;]/).map((c) => c.trim()));
    if (rows.length === 0 || rows.some((r) => r.length !== 2 || r[0] === '' || !/^-?[0-9]+([.,][0-9]{1,2})?$/.test(r[1]))) return null;
    return rows.map(([lineCode, figure]) => ({ lineCode, figure: figure.replace(',', '.') }));
}

/** The areas a real month can be without: a person may state that there was nothing, and where it shows. */
export const mayStateNone = (kind: ParallelCheckKind): boolean => kind === 'SALES' || kind === 'PURCHASES';
/** Whether a side has no document at all. A voided one was never a sale. */
export const hasNoDocuments = (lines: readonly ParallelLine[]): boolean => lines.every((l) => l.amount === '0' || l.lineCode === 'VOIDED.COUNT');

export type FormerRefusal = 'NONE' | 'TOO_MANY' | 'LINE_UNKNOWN' | 'LINE_TWICE' | 'FIGURE_INVALID' | 'LINE_MISSING' | 'ALL_ZERO' | 'NOT_NONE';

/** The former system's side, checked and in order, or why it is refused. Zeros alone are taken only where a person states there was nothing. */
export function readFormerSide(kind: ParallelCheckKind, figures: unknown, statedNone = false): { readonly lines: ParallelLine[] } | { readonly refused: FormerRefusal; readonly lineCodes?: string[] } {
    if (!Array.isArray(figures) || figures.length === 0) return { refused: 'NONE' };
    if (figures.length > PARALLEL_LINES_MAX) return { refused: 'TOO_MANY' };
    const byCode = new Map<string, string>();
    for (const raw of figures as unknown[]) {
        const { lineCode, figure } = (raw ?? {}) as { lineCode?: unknown; figure?: unknown };
        if (typeof lineCode !== 'string' || !isParallelLine(kind, lineCode)) return { refused: 'LINE_UNKNOWN' };
        if (byCode.has(lineCode)) return { refused: 'LINE_TWICE', lineCodes: [lineCode] };
        const amount = parallelAmount(lineCode, figure);
        if (amount === null) return { refused: 'FIGURE_INVALID', lineCodes: [lineCode] };
        byCode.set(lineCode, amount);
    }
    const missing = REQUIRED[kind].filter((c) => !byCode.has(c));
    if (missing.length > 0) return { refused: 'LINE_MISSING', lineCodes: missing };
    const allZero = [...byCode.values()].every((a) => a === '0');
    if (statedNone && !(allZero && mayStateNone(kind))) return { refused: 'NOT_NONE' };
    if (allZero && !statedNone) return { refused: 'ALL_ZERO' };
    return { lines: inOrder([...byCode].map(([lineCode, amount]) => ({ lineCode, amount }))) };
}

/** Lines in one order, so that the same figures are always the same content. */
export const inOrder = (lines: readonly ParallelLine[]): ParallelLine[] => [...lines].sort((a, b) => (a.lineCode < b.lineCode ? -1 : a.lineCode > b.lineCode ? 1 : 0));

// ─── Comparing ────────────────────────────────────────────────────────────

export interface ParallelDifference {
    readonly lineCode: string;
    /** Null where the side does not name the line. */
    readonly formerAmount: string | null;
    readonly erpAmount: string | null;
    /** ERP less the former system; null where one side does not name the line. */
    readonly differenceAmount: string | null;
}

export interface ParallelComparison {
    readonly result: 'MATCHES' | 'DIFFERS';
    readonly linesCompared: number;
    readonly differences: readonly ParallelDifference[];
}

export function compareParallel(kind: ParallelCheckKind, former: readonly ParallelLine[], erp: readonly ParallelLine[]): ParallelComparison {
    const [a, b] = [former, erp].map((side) => new Map(side.map((l) => [l.lineCode, l.amount])));
    const codes = [...new Set([...REQUIRED[kind], ...a.keys(), ...b.keys()])].sort();
    const differences = codes.flatMap((lineCode): ParallelDifference[] => {
        const [formerAmount, erpAmount] = [a.get(lineCode) ?? null, b.get(lineCode) ?? null];
        if (formerAmount !== null && erpAmount !== null) {
            const difference = BigInt(erpAmount) - BigInt(formerAmount);
            return difference === BigInt(0) ? [] : [{ lineCode, formerAmount, erpAmount, differenceAmount: difference.toString() }];
        }
        // A line both sides have to state is never excused by a zero.
        const only = formerAmount ?? erpAmount;
        return !REQUIRED[kind].includes(lineCode) && only === '0' ? [] : [{ lineCode, formerAmount, erpAmount, differenceAmount: null }];
    });
    return { result: differences.length === 0 && codes.length > 0 ? 'MATCHES' : 'DIFFERS', linesCompared: codes.length, differences };
}

/** Rounding explains one cent on one line of money, and nothing else. */
export function isRounding(lineCode: string, differenceAmount: string | null): boolean {
    return isMoneyLine(lineCode) && (differenceAmount === '1' || differenceAmount === '-1');
}

// ─── Sign-off ─────────────────────────────────────────────────────────────

export interface ParallelLatestCheck {
    readonly checkKind: ParallelCheckKind;
    readonly recordedByUserId: string;
    /** The pay run it read, for a payroll check. */
    readonly payRunId: string | null;
    readonly openDifferences: number;
}

export interface ParallelGaps {
    readonly missing: readonly ParallelCheckKind[];
    readonly unexplained: readonly ParallelCheckKind[];
    /** The second payroll check is the first one again. */
    readonly secondNotSeparate: boolean;
}

/** Another pay run, or another person on the same one. */
export function isSecondPayrollCheck(first: Pick<ParallelLatestCheck, 'recordedByUserId' | 'payRunId'>, second: Pick<ParallelLatestCheck, 'recordedByUserId' | 'payRunId'>): boolean {
    return first.payRunId !== second.payRunId || first.recordedByUserId !== second.recordedByUserId;
}

export function parallelGaps(scope: readonly ParallelCheckKind[], latest: readonly ParallelLatestCheck[]): ParallelGaps {
    const of = new Map(latest.map((c) => [c.checkKind, c]));
    const [first, second] = [of.get('PAYROLL'), of.get('PAYROLL_SECOND')];
    return {
        missing: scope.filter((k) => !of.has(k)),
        unexplained: scope.filter((k) => (of.get(k)?.openDifferences ?? 0) > 0),
        secondNotSeparate: first !== undefined && second !== undefined && !isSecondPayrollCheck(first, second),
    };
}

// ─── The certificate ──────────────────────────────────────────────────────

export const PARALLEL_CERTIFICATE_CONTRACT = 'inflect-erp-parallel/1' as const;

export interface ParallelCertificateCheck {
    readonly checkKind: ParallelCheckKind;
    readonly revision: number;
    readonly checkResult: 'MATCHES' | 'DIFFERS';
    readonly linesCompared: number;
    readonly contentHash: string;
    /** Differences by what explained them; empty for a match. */
    readonly causes: Partial<Record<ParallelCause, number>>;
}

/** Codes, counts and hashes. No name, no number of the company and no pay. */
export interface ParallelCertificate {
    readonly contract: typeof PARALLEL_CERTIFICATE_CONTRACT;
    readonly runId: string;
    readonly periodCode: string;
    /** A keyed digest of the company's number, so the live book can tell it is its own. */
    readonly taxpayerDigest: string;
    readonly scope: readonly ParallelCheckKind[];
    readonly notInScope: readonly ParallelCheckKind[];
    readonly checks: readonly ParallelCertificateCheck[];
    readonly closeRevision: number;
    readonly closeFrozenHash: string;
    readonly approvedAlone: boolean;
    readonly signedAt: string;
}

const HASH = /^[0-9a-f]{64}$/;
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 1;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const hasExactly = (v: Record<string, unknown>, keys: readonly string[]) => Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const kindsIn = (v: unknown): v is ParallelCheckKind[] => Array.isArray(v) && v.every((k) => (PARALLEL_CHECK_KINDS as readonly unknown[]).includes(k));

function isCertificateCheck(v: unknown): v is ParallelCertificateCheck {
    if (!isRecord(v) || !hasExactly(v, ['checkKind', 'revision', 'checkResult', 'linesCompared', 'contentHash', 'causes'])) return false;
    if (!kindsIn([v.checkKind]) || !isCount(v.revision) || !isCount(v.linesCompared) || typeof v.contentHash !== 'string' || !HASH.test(v.contentHash) || !isRecord(v.causes)) return false;
    const causes = Object.entries(v.causes);
    if (!causes.every(([code, n]) => (PARALLEL_CAUSES as readonly string[]).includes(code) && isCount(n))) return false;
    return v.checkResult === (causes.length === 0 ? 'MATCHES' : 'DIFFERS') && causes.reduce((sum, [, n]) => sum + (n as number), 0) <= v.linesCompared;
}

/** A certificate of a whole month, or null. One that names an area and no check of it is none. */
export function parseParallelCertificate(v: unknown): ParallelCertificate | null {
    if (!isRecord(v) || !hasExactly(v, ['contract', 'runId', 'periodCode', 'taxpayerDigest', 'scope', 'notInScope', 'checks', 'closeRevision', 'closeFrozenHash', 'approvedAlone', 'signedAt'])) return null;
    const { scope, notInScope, checks } = v;
    if (v.contract !== PARALLEL_CERTIFICATE_CONTRACT || !kindsIn(scope) || !kindsIn(notInScope) || !Array.isArray(checks) || !checks.every(isCertificateCheck)) return null;
    if (typeof v.runId !== 'string' || !/^[a-z0-9]{8,40}$/.test(v.runId) || typeof v.periodCode !== 'string' || !isPeriodCode(v.periodCode)) return null;
    if (typeof v.taxpayerDigest !== 'string' || !HASH.test(v.taxpayerDigest) || typeof v.closeFrozenHash !== 'string' || !HASH.test(v.closeFrozenHash) || !isCount(v.closeRevision)) return null;
    if (typeof v.approvedAlone !== 'boolean' || typeof v.signedAt !== 'string' || !isMoment(v.signedAt)) return null;
    const expected = parallelScope({ payroll: scope.includes('PAYROLL'), stock: scope.includes('STOCK'), vat: scope.includes('VAT') });
    const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
    if (!same(scope, expected) || !same(notInScope, PARALLEL_CHECK_KINDS.filter((k) => !expected.includes(k))) || !same(checks.map((c) => c.checkKind), expected)) return null;
    return {
        contract: v.contract, runId: v.runId, periodCode: v.periodCode, taxpayerDigest: v.taxpayerDigest, scope, notInScope, checks,
        closeRevision: v.closeRevision, closeFrozenHash: v.closeFrozenHash, approvedAlone: v.approvedAlone, signedAt: v.signedAt,
    };
}

const isMoment = (v: string): boolean => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) && !Number.isNaN(Date.parse(v));
