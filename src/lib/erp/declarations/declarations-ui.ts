/**
 * What the screens of the payroll declarations share (Inflect Business P24):
 * the paths they read, the badges, which act stands open on a filing, and what
 * mends each finding. Pure: a page decides nothing the server has not said.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import { ledgerAmountText } from '@/lib/erp/ledger-ui';
import type { DeclarationDetail, DeclarationSummary, MonthReconciliation } from '@/app-layer/usecases/erp/hr/declarations/views';
import type { DeclarationPaymentsView } from '@/app-layer/usecases/erp/hr/declarations/payments';
import type { AttemptView } from '@/app-layer/usecases/erp/hr/declarations/attempt-support';
import type { DeadlineState } from '@/lib/erp/hr/wire';
import {
    ATTEMPT_SERVICES, DECLARATION_KINDS, OPEN_ATTEMPTS,
    type AttemptService, type AttemptStatus, type DeclarationDiscardCode, type DeclarationFindingCode, type DeclarationKind, type DeclarationOutcome, type DeclarationStatus, type FiledResult,
} from './contract';

export const DECLARATIONS_PATH = '/erp/hr/declarations';
export const FILING_ATTEMPTS_PATH = '/erp/hr/filing-attempts';
export const DECLARATION_MONTH_PATH = `${DECLARATIONS_PATH}/month`;
export const DECLARATION_CURRENCY = 'EUR';

// ─── Paths ────────────────────────────────────────────────────────────────

export const isDeclarationMonth = (raw: string | null | undefined): raw is string => /^20\d\d-(0[1-9]|1[0-2])$/.test(raw ?? '');
export const declarationKindOf = (raw: string | null | undefined): DeclarationKind | null => DECLARATION_KINDS.find((k) => k === raw) ?? null;

export function declarationListPath(bookId: string, filter: { kind?: string | null; month?: string | null }): string {
    const q = new URLSearchParams({ bookId });
    const kind = declarationKindOf(filter.kind);
    if (kind) q.set('declarationKind', kind);
    if (isDeclarationMonth(filter.month)) q.set('periodLabel', filter.month);
    return `${DECLARATIONS_PATH}?${q.toString()}`;
}
export const declarationPath = (id: string): string => `${DECLARATIONS_PATH}/${id}`;
export const declarationRecordPath = (id: string, recordId: string): string => `${declarationPath(id)}/records/${recordId}`;
export const declarationPaymentsPath = (id: string): string => `${declarationPath(id)}/payments`;
export const controlSheetPath = (id: string, form: 'D1' | 'D6'): string => `${declarationPath(id)}/control-sheet?form=${form}`;
export const declarationFilePath = (id: string): string => `${declarationPath(id)}/file`;
export const filingChoicesPath = (bookId: string): string => `${DECLARATIONS_PATH}/choices?bookId=${encodeURIComponent(bookId)}`;
export const employerDetailPath = (bookId: string): string => `${DECLARATIONS_PATH}/employer?bookId=${encodeURIComponent(bookId)}`;
export const namePartsPath = (employmentId: string): string => `${DECLARATIONS_PATH}/names/${employmentId}`;
export const attemptStepsPath = (attemptId: string): string => `${FILING_ATTEMPTS_PATH}/${attemptId}/steps`;
export const attemptProtocolsPath = (attemptId: string): string => `${FILING_ATTEMPTS_PATH}/${attemptId}/protocols`;

export interface MonthKey {
    readonly bookId: string;
    readonly kind: DeclarationKind;
    readonly month: string;
}
export function monthApiPath({ bookId, kind, month }: MonthKey): string {
    return `${DECLARATION_MONTH_PATH}?${new URLSearchParams({ bookId, declarationKind: kind, periodLabel: month }).toString()}`;
}
export function disputesPath({ bookId, kind, month }: MonthKey): string {
    return `${DECLARATIONS_PATH}/disputes?${new URLSearchParams({ bookId, declarationKind: kind, periodLabel: month }).toString()}`;
}
/** The month's own page. */
export function monthPagePath({ bookId, kind, month }: MonthKey): string {
    return `${DECLARATION_MONTH_PATH}?${new URLSearchParams({ book: bookId, kind, month }).toString()}`;
}

// ─── How it reads ─────────────────────────────────────────────────────────

export const DECLARATION_STATUS_VARIANT: Readonly<Record<DeclarationStatus, StatusBadgeVariant>> = {
    DRAFT: 'info', PENDING_APPROVAL: 'warning', APPROVED: 'success', DISCARDED: 'neutral',
};
export const DECLARATION_OUTCOME_VARIANT: Readonly<Record<DeclarationOutcome, StatusBadgeVariant>> = {
    ACCEPTED: 'success', PARTLY_ACCEPTED: 'warning', REJECTED: 'error',
};
export const FILED_RESULT_VARIANT: Readonly<Record<FiledResult, StatusBadgeVariant>> = { PENDING: 'neutral', ACCEPTED: 'success', REJECTED: 'error' };
export const ATTEMPT_VARIANT: Readonly<Record<AttemptStatus, StatusBadgeVariant>> = {
    READY: 'info', DISPATCHING: 'info', UNKNOWN: 'warning', RECEIVED: 'info', ACCEPTED: 'success', PARTLY_ACCEPTED: 'warning', REJECTED: 'error', NOT_SENT: 'neutral',
};
export const PERSON_STATE_VARIANT: Readonly<Record<MonthReconciliation['people'][number]['state'], StatusBadgeVariant>> = {
    ACCEPTED: 'success', CHANGED_SINCE: 'warning', REFUSED: 'error', NOT_ACCEPTED: 'neutral',
};

/** The server's decimal text in the reader's locale. A zero is a figure here, not a dash. */
export function declaredAmountText(text: string, locale: string, currency: string = DECLARATION_CURRENCY): string {
    if (/^-?0+(\.0+)?$/.test(text)) return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(0);
    // The word joiner keeps a minus on the line of its amount.
    return ledgerAmountText(text, currency, locale).replace(/^-/, '-\u2060');
}
export const isZeroText = (text: string): boolean => /^-?0+(\.0+)?$/.test(text);

/** Near enough to say so. */
const DUE_SOON_DAYS = 5;
const dayNumber = (day: string): number => Date.parse(`${day}T00:00:00.000Z`) / 86_400_000;

/** How near its due day is. Nothing is due once the authority has it or it was put aside. */
export function dueStateOf(d: Pick<DeclarationSummary, 'status' | 'outcome' | 'numbered' | 'dueOn'>, today: string): DeadlineState | null {
    if (d.status === 'DISCARDED' || d.outcome !== null || d.numbered) return null;
    const left = dayNumber(d.dueOn) - dayNumber(today);
    return left < 0 ? 'LATE' : left <= DUE_SOON_DAYS ? 'DUE_SOON' : 'ON_TIME';
}

// ─── What mends a finding ─────────────────────────────────────────────────

export type FindingFix = 'person' | 'name' | 'employer' | 'runs' | null;
/** Where the reader goes to mend it; null when the sentence itself says what to do. */
export const FINDING_FIX: Readonly<Record<DeclarationFindingCode, FindingFix>> = {
    IDENTITY_MISSING: 'person', NAME_NOT_DIVIDED: 'name', WORKER_NOT_SUPPORTED: null, ACTIVITY_CODE_NOT_FOUR_DIGITS: 'person', ACTIVITY_ROW_MISSING: 'employer',
    DAYS_DO_NOT_ADD_UP: 'person', SAME_PERSON_TWICE: 'person', PAYROLL_DIFFERS: 'runs', NEGATIVE_AMOUNT: 'runs',
    INCREASE_BASIS_NEEDED: null, COLUMN_STATED_TWICE: null, TOO_MANY_COLUMNS: null, PERMISSION_NEEDED: null,
    PERSON_LEFT_OUT: 'person', PAY_RUN_WAITING: 'runs', UNPAID_LEAVE_COUNT: 'person', VOUCHER_TAX_APART: null, OVERDUE: null,
};

/** What preparing again has to be told, read from what stopped the last one. */
export function askedFor(findings: DeclarationDetail['findings']): { readonly basis: boolean; readonly permission: boolean } {
    return { basis: findings.some((f) => f.code === 'INCREASE_BASIS_NEEDED'), permission: findings.some((f) => f.code === 'PERMISSION_NEEDED') };
}

/** One finding once, with everybody it names. */
export function groupFindings(findings: DeclarationDetail['findings'], severity: 'BLOCKER' | 'WARNING') {
    const groups = new Map<DeclarationFindingCode, { code: DeclarationFindingCode; people: NonNullable<DeclarationDetail['findings'][number]['person']>[]; liabilities: NonNullable<DeclarationDetail['findings'][number]['liability']>[] }>();
    for (const f of findings) {
        if (f.severity !== severity) continue;
        const group = groups.get(f.code) ?? { code: f.code, people: [], liabilities: [] };
        if (f.person && !group.people.some((p) => p.employmentId === f.person?.employmentId)) group.people.push(f.person);
        if (f.liability && !group.liabilities.includes(f.liability)) group.liabilities.push(f.liability);
        groups.set(f.code, group);
    }
    return [...groups.values()];
}

/** Why one is put aside, at each point of its life: the reasons that can be true there. */
export const DISCARD_CODES_AT: Readonly<Record<Exclude<DeclarationStatus, 'DISCARDED'>, readonly DeclarationDiscardCode[]>> = {
    DRAFT: ['PREPARED_IN_ERROR', 'SOURCE_CHANGED'],
    PENDING_APPROVAL: ['PREPARED_IN_ERROR', 'SOURCE_CHANGED', 'RESULT_REFUSED'],
    APPROVED: ['PREPARED_IN_ERROR', 'SOURCE_CHANGED', 'NOT_SUBMITTED'],
};

// ─── Filings ──────────────────────────────────────────────────────────────

export const ATTEMPT_ACTS = ['receipt', 'decision', 'uncertain', 'signingRefused', 'notSent', 'receiptWithdrawn', 'owner'] as const;
export type AttemptAct = (typeof ATTEMPT_ACTS)[number];

/** The states each step is taken from. Handing off is offered for both forms at once, on the tab itself. */
const ACT_FROM: Readonly<Record<AttemptAct, readonly AttemptStatus[]>> = {
    receipt: ['DISPATCHING', 'UNKNOWN'],
    decision: ['RECEIVED', 'DISPATCHING', 'UNKNOWN'],
    uncertain: ['DISPATCHING'],
    signingRefused: ['READY', 'DISPATCHING'],
    notSent: ['READY', 'DISPATCHING', 'UNKNOWN'],
    receiptWithdrawn: ['RECEIVED'],
    owner: OPEN_ATTEMPTS,
};
export const actsOf = (status: AttemptStatus): AttemptAct[] => ATTEMPT_ACTS.filter((act) => ACT_FROM[act].includes(status));

/** What the authority can have answered: before a number is recorded, only that it refused the file. */
export function outcomesOf(attempt: Pick<AttemptView, 'status' | 'service'>, recordCount: number): DeclarationOutcome[] {
    if (attempt.status !== 'RECEIVED') return ['REJECTED'];
    return attempt.service === 'NAP_D1' && recordCount > 1 ? ['ACCEPTED', 'PARTLY_ACCEPTED', 'REJECTED'] : ['ACCEPTED', 'REJECTED'];
}

/** Each form's filings, the newest first; the newest is the one that takes a step. */
export function attemptsByForm<T extends AttemptView>(attempts: readonly T[]): Array<{ readonly service: AttemptService; readonly attempts: T[] }> {
    return ATTEMPT_SERVICES.map((service) => ({ service, attempts: attempts.filter((a) => a.service === service).sort((a, b) => b.attemptNo - a.attemptNo) })).filter((g) => g.attempts.length > 0);
}
/** What is handed off together: the newest filing of every form that waits for it. */
export const readyToHandOff = <T extends AttemptView>(attempts: readonly T[]): T[] => attemptsByForm(attempts).flatMap((g) => (g.attempts[0].status === 'READY' ? [g.attempts[0]] : []));

/** How the answer reached whoever records it. The server holds the same list. */
export const DECLARATION_ANSWER_SOURCES = ['PORTAL', 'EMAIL_NOTICE', 'PAPER'] as const;
/** What a protocol is kept as. The server holds the same list and limit. */
export const PROTOCOL_TYPES = ['application/pdf', 'application/xml', 'text/plain', 'text/html'] as const;
export type ProtocolType = (typeof PROTOCOL_TYPES)[number];
export const PROTOCOL_MAX_BYTES = 2 * 1024 * 1024;
const TYPE_BY_ENDING: Readonly<Record<string, ProtocolType>> = { pdf: 'application/pdf', xml: 'application/xml', txt: 'text/plain', html: 'text/html', htm: 'text/html' };

/** What a chosen file is, by its ending: browsers name XML in more than one way. Null for anything not kept. */
export function protocolTypeOf(fileName: string): ProtocolType | null {
    return TYPE_BY_ENDING[fileName.split('.').pop()?.toLowerCase() ?? ''] ?? null;
}

/** Error codes as typed: one on a line, or parted by commas. */
export const codesIn = (text: string): string[] => [...new Set(text.split(/[\n,;]+/).map((c) => c.trim()).filter(Boolean))];
export const MAX_RESULT_CODES = 50;

export type RecordAnswer = 'ACCEPTED' | 'REJECTED';
export type RecordAnswers = Readonly<Record<string, { readonly outcome: RecordAnswer; readonly codes: string }>>;
/** What is wrong with a result per record, or null: at least one each way, and codes on every refused one. */
export function recordAnswersProblem(recordIds: readonly string[], answers: RecordAnswers): 'oneEachWay' | 'recordCodes' | null {
    const given = recordIds.map((id) => answers[id] ?? { outcome: 'ACCEPTED' as const, codes: '' });
    const refused = given.filter((a) => a.outcome === 'REJECTED');
    if (refused.length === 0 || refused.length === given.length) return 'oneEachWay';
    return refused.some((a) => codesIn(a.codes).length === 0 || codesIn(a.codes).length > MAX_RESULT_CODES) ? 'recordCodes' : null;
}

// ─── A month ──────────────────────────────────────────────────────────────

/** Whoever still needs something comes first; the order of the rest is the server's. */
const PERSON_ORDER: Readonly<Record<MonthReconciliation['people'][number]['state'], number>> = { REFUSED: 0, CHANGED_SINCE: 1, NOT_ACCEPTED: 2, ACCEPTED: 3 };
export const peopleInOrder = (people: MonthReconciliation['people']): MonthReconciliation['people'] => [...people].sort((a, b) => PERSON_ORDER[a.state] - PERSON_ORDER[b.state]);

// ─── Payments ─────────────────────────────────────────────────────────────

export const PAYMENT_OUTCOME_VARIANT: Readonly<Record<DeclarationPaymentsView['liabilities'][number]['outcome'], StatusBadgeVariant>> = {
    TO_PROPOSE: 'warning', COVERED: 'success', NOTHING_DUE: 'neutral', OVERPAID: 'error',
};

/** The ids a refusal names, when it names any. */
export function idsIn(details: Readonly<Record<string, unknown>> | null, key: string): string[] {
    const raw = details?.[key];
    return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : [];
}
export const idIn = (details: Readonly<Record<string, unknown>> | null, key: string): string | null => {
    const raw = details?.[key];
    return typeof raw === 'string' && raw !== '' ? raw : null;
};
