/**
 * Client-side helpers of the month-close screens (Inflect Business P18): the
 * API paths, what the reads return as the browser holds it, the badge of each
 * state, what still holds a month back and the refusals the pages have a
 * sentence for.
 *
 * Client-safe: the only server names here are types. Never import a value from
 * `readings.ts`, `snapshot.ts` or a usecase into this file: they need Node.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { listErpCloseAdjustments } from '@/app-layer/usecases/erp/close/adjustments';
import type { getErpCloseApproverSetting } from '@/app-layer/usecases/erp/close/approver';
import type { listErpCloseImports } from '@/app-layer/usecases/erp/close/imports';
import type { getErpCloseSnapshot } from '@/app-layer/usecases/erp/close/lock';
import type { listErpPeriodReopenings } from '@/app-layer/usecases/erp/close/reopenings';
import type { getErpCloseRun, listErpCloseRuns } from '@/app-layer/usecases/erp/close/runs';
import { minorAsText } from '../ledger';
import { ERP_LEDGER_PAGE_SIZE, type Wire } from '../ledger-ui';
import { ERP_REVERSING_ADJUSTMENT_KINDS, isYearEndPeriod, ERP_CLOSE_ADJUSTMENT_KINDS, parseBalanceMinor, type ErpCloseAdjustmentKind } from './codes';
import type { ErpExternalCloseSourceCode } from './contract';
import type { CloseItemReading } from './readings';

// ─── What the API returns, as the browser holds it ────────────────────────

export type CloseRunsWire = Wire<Awaited<ReturnType<typeof listErpCloseRuns>>>;
export type CloseRunRow = CloseRunsWire['runs'][number];
type RunRead = Wire<Awaited<ReturnType<typeof getErpCloseRun>>>;
export type CloseReadingWire = Wire<CloseItemReading>;
/** A line's reading is kept as JSON; only the server writes it, in the reading's own shape. */
export type CloseItemWire = Omit<RunRead['items'][number], 'reading'> & { reading: CloseReadingWire | null };
export type CloseRunWire = Omit<RunRead, 'items'> & { items: CloseItemWire[] };
export type CloseBlockerWire = { code: string; ref?: string; count?: number; amountMinor?: string };
export type CloseAdjustmentsWire = Wire<Awaited<ReturnType<typeof listErpCloseAdjustments>>>;
export type CloseAdjustmentRow = CloseAdjustmentsWire['adjustments'][number];
export type CloseImportsWire = Wire<Awaited<ReturnType<typeof listErpCloseImports>>>;
export type CloseImportRow = CloseImportsWire['imports'][number];
export type CloseReopeningsWire = Wire<Awaited<ReturnType<typeof listErpPeriodReopenings>>>;
export type CloseReopeningRow = CloseReopeningsWire['reopenings'][number];
export type CloseSnapshotWire = Wire<Awaited<ReturnType<typeof getErpCloseSnapshot>>>;

export interface ClosePeriod {
    id: string;
    periodCode: string;
    startsOn: string;
    endsOn: string;
    currency: string;
    status: string;
    version: number;
}

/** What this person may do in a close, as the server decided it when the page was read. */
/** Whether the book asks for a second person, and every change of that. */
export type CloseApproverSettingWire = Wire<Awaited<ReturnType<typeof getErpCloseApproverSetting>>>;

export interface CloseRights {
    /** Starts, signs, freezes, proposes and imports. */
    prepare: boolean;
    /** Locks and decides on what was prepared. */
    approve: boolean;
    /** The book's own setting lets one person prepare and approve; false when it is not known. */
    onePersonAllowed: boolean;
    /** The reader, to tell their own proposals from a colleague's. */
    userId: string | null;
}

// ─── Views and paths ──────────────────────────────────────────────────────

export const ERP_CLOSE_VIEWS = ['months', 'reopenings'] as const;
export type ErpCloseView = (typeof ERP_CLOSE_VIEWS)[number];
export const closeViewOf = (value: string | null | undefined): ErpCloseView => (value === 'reopenings' ? 'reopenings' : 'months');

export const closeBase = (bookId: string) => `/erp/books/${encodeURIComponent(bookId)}/close`;
export const closeApproverPath = (bookId: string) => `${closeBase(bookId)}/approver-setting`;
export const closeRunsPath = (bookId: string) => `${closeBase(bookId)}/runs?limit=${ERP_LEDGER_PAGE_SIZE}`;
export const closeReopeningsPath = (bookId: string) => `${closeBase(bookId)}/reopenings?limit=${ERP_LEDGER_PAGE_SIZE}`;
/** The run's page names its book, because a run is read through its book. */
export const closeRunHref = (tenantSlug: string, bookId: string, runId: string) =>
    `/t/${tenantSlug}/erp/close/${encodeURIComponent(runId)}?book=${encodeURIComponent(bookId)}`;

// ─── Months ───────────────────────────────────────────────────────────────

/** Where a month stands, from its period and the newest close made for it. */
export const CLOSE_MONTH_STATES = ['OPEN', 'IN_PROGRESS', 'FROZEN', 'LOCKED', 'CLOSED'] as const;
export type CloseMonthState = (typeof CLOSE_MONTH_STATES)[number];
export const CLOSE_MONTH_VARIANT: Readonly<Record<CloseMonthState, StatusBadgeVariant>> = {
    OPEN: 'neutral',
    IN_PROGRESS: 'info',
    FROZEN: 'warning',
    LOCKED: 'success',
    CLOSED: 'success',
};

export interface CloseMonth {
    period: ClosePeriod;
    /** The newest close of the month, live or reopened. */
    run: CloseRunRow | null;
    state: CloseMonthState;
    /** The month whose turn it is: every earlier one is closed. */
    next: boolean;
    /** The latest closed month, the only one that opens again. */
    reopenable: boolean;
}

const LIVE = new Set(['OPEN', 'PROVISIONAL', 'LOCKED']);

/** Every month of the book, newest first, with its newest close. */
export function closeMonthsOf(periods: readonly ClosePeriod[], runs: readonly CloseRunRow[]): CloseMonth[] {
    const newest = new Map<string, CloseRunRow>();
    for (const run of runs) {
        const held = newest.get(run.periodCode);
        if (!held || run.revision > held.revision) newest.set(run.periodCode, run);
    }
    const sorted = [...periods].sort((a, b) => (a.periodCode < b.periodCode ? 1 : -1));
    const next = [...sorted].reverse().find((p) => p.status !== 'CLOSED')?.periodCode;
    const reopenable = sorted.find((p) => p.status === 'CLOSED')?.periodCode;
    return sorted.map((period) => {
        const run = newest.get(period.periodCode) ?? null;
        const live = run && LIVE.has(run.closeStatus) ? run.closeStatus : null;
        const state: CloseMonthState =
            period.status === 'CLOSED' ? (live === 'LOCKED' ? 'LOCKED' : 'CLOSED') : live === 'PROVISIONAL' ? 'FROZEN' : live === 'OPEN' ? 'IN_PROGRESS' : 'OPEN';
        return { period, run, state, next: period.periodCode === next, reopenable: period.periodCode === reopenable };
    });
}

/** An open month nobody is closing yet takes a new close. */
export const mayStartClose = (month: CloseMonth) => month.state === 'OPEN';

// ─── The checklist ────────────────────────────────────────────────────────

/** How a line of the checklist stands for the person reading it. */
export const CLOSE_ITEM_STANDINGS = ['SIGNED', 'NOTHING', 'READY', 'CHANGED', 'HELD'] as const;
export type CloseItemStanding = (typeof CLOSE_ITEM_STANDINGS)[number];
export const CLOSE_ITEM_VARIANT: Readonly<Record<CloseItemStanding, StatusBadgeVariant>> = {
    SIGNED: 'success',
    NOTHING: 'neutral',
    READY: 'info',
    CHANGED: 'warning',
    HELD: 'error',
};

export function closeItemStanding(item: CloseItemWire): CloseItemStanding {
    const { reading } = item;
    if (reading ? !reading.applies : item.itemStatus === 'NOT_APPLICABLE') return 'NOTHING';
    if (item.itemStatus === 'SIGNED' && item.current) return 'SIGNED';
    if (!reading?.agrees) return 'HELD';
    return item.itemStatus === 'OPEN' || item.itemStatus === 'NOT_APPLICABLE' ? 'READY' : 'CHANGED';
}

/**
 * Whether anybody has stated the source's figures. Until an outside balance is
 * imported and approved the reading carries zeros for it, and a zero there
 * would say the bank holds nothing. What a bank statement says is stated
 * already, so it tells nothing about the accounts beside it.
 */
export function closeSourceStated(reading: Pick<CloseReadingWire, 'figures' | 'blockers'>): boolean {
    const waits = reading.blockers.some((b) => ['IMPORT_MISSING', 'IMPORT_NOT_REVIEWED', 'PAYROLL_MISSING'].includes(b.code));
    return !waits || reading.figures.some((f) => f.figure !== 'BANK_STATEMENT_BALANCE' && f.sourceMinor !== '0');
}

export const isWorkingClose = (status: string) => status === 'OPEN' || status === 'PROVISIONAL';

/** A line is signed only while it agrees; the server asks the same. */
export function maySignItem(run: Pick<CloseRunWire, 'closeStatus'>, item: CloseItemWire, rights: CloseRights): boolean {
    const standing = closeItemStanding(item);
    return rights.prepare && isWorkingClose(run.closeStatus) && (standing === 'READY' || standing === 'CHANGED');
}

/** The lines that keep the month from locking, as the server counts them. */
export function closeHoldsOf(run: Pick<CloseRunWire, 'items'>): CloseItemWire[] {
    return run.items.filter((item) => !['SIGNED', 'NOTHING'].includes(closeItemStanding(item)));
}

/** What a close under way waits for next, asked in the server's own order. */
export const CLOSE_WAITS = ['FREEZE', 'FREEZE_AGAIN', 'LINES', 'OTHER_PERSON', 'APPROVER', 'READY'] as const;
export type CloseWait = (typeof CLOSE_WAITS)[number];
export function closeWaitOf(run: CloseRunWire, rights: CloseRights): CloseWait | null {
    if (!isWorkingClose(run.closeStatus)) return null;
    if (closeHoldsOf(run).length > 0) return 'LINES';
    if (run.closeStatus === 'OPEN') return 'FREEZE';
    if (run.frozenIsCurrent !== true) return 'FREEZE_AGAIN';
    if (!rights.approve) return 'APPROVER';
    return run.frozenByUserId === rights.userId && !rights.onePersonAllowed ? 'OTHER_PERSON' : 'READY';
}
export const mayFreeze = (run: CloseRunWire, rights: CloseRights) => rights.prepare && isWorkingClose(run.closeStatus) && run.frozenIsCurrent !== true;
export const mayLock = (run: CloseRunWire, rights: CloseRights) => closeWaitOf(run, rights) === 'READY';

// ─── Blockers ─────────────────────────────────────────────────────────────

/** Every blocker the pages have a sentence for (`erp.close.blocker.<code>`). */
export const CLOSE_BLOCKERS = [
    'DRAFT_JOURNAL', 'BILL_NOT_APPROVED', 'BILL_NOT_POSTED', 'SALE_NOT_POSTED', 'SALE_HELD', 'SOURCE_HELD', 'REVERSAL_DUE', 'IMPORT_NOT_REVIEWED', 'IMPORT_MISSING',
    'ITEM_PENDING', 'VAT_NOT_REGISTERED', 'VAT_RULES_MISSING', 'VAT_UNDECIDED', 'VAT_RETURN_MISSING', 'VAT_RETURN_REJECTED', 'VAT_RETURN_NOT_APPROVED', 'VAT_RETURN_OUTDATED', 'VAT_NOT_CLAIMED',
    'VAT_COST_CHANGED', 'VAT_YEAR_NOT_IN_COST', 'VAT_YEAR_COST_CHANGED', 'VAT_COST_IN_ASSET',
    'ADJUSTMENT_NOT_DECIDED', 'NOT_REMEASURED', 'RESULT_NOT_TRANSFERRED', 'ACCOUNT_LINE_MISSING', 'REGISTER_TOO_LARGE', 'ASSETS_AWAITING_APPROVAL',
    'DEPRECIATION_AWAITING_APPROVAL', 'DEPRECIATION_NOT_POSTED', 'ASSET_CHANGES_UNDECIDED', 'BANK_MATCH_NOT_APPROVED', 'BANK_UNMATCH_NOT_APPROVED',
    'BANK_STATEMENT_MISSING', 'BANK_STATEMENT_GAP', 'BANK_LINES_UNDECIDED', 'BANK_TRANSACTIONS_OPEN', 'BANK_OTHER_CURRENCY',
    'PAY_RUN_NOT_POSTED', 'PAY_RUN_NOT_APPROVED', 'PAYROLL_MISSING', 'VIES_NOT_PREPARED', 'VIES_CHANGED', 'PAY_RUN_PEOPLE_LEFT_OUT',
    'STOCK_COST_MISSING', 'STOCK_POLICY_MISSING', 'STOCK_VALUE_TOO_LARGE', 'STOCK_BEHIND', 'STOCK_NOT_READ', 'STOCK_NOT_POSTED', 'STOCK_JOURNAL_DRAFT', 'STOCK_COST_UNDECIDED',
    'STOCK_BILL_NOT_SETTLED', 'STOCK_QUANTITY_DIFFERS', 'STOCK_LAYERS_DIFFER',
] as const;
export type CloseBlockerCode = (typeof CLOSE_BLOCKERS)[number];
export const closeBlockerKey = (code: string): CloseBlockerCode | 'generic' => CLOSE_BLOCKERS.find((c) => c === code) ?? 'generic';

/** Codes whose reference is itself a code, a revision or the month, so it is never printed as a record. */
const NO_REFS = new Set(['SALE_HELD', 'SOURCE_HELD', 'IMPORT_NOT_REVIEWED', 'VAT_RETURN_REJECTED', 'VAT_RETURN_NOT_APPROVED', 'VAT_RETURN_OUTDATED', 'DEPRECIATION_NOT_POSTED']);

export interface CloseBlockerGroup {
    code: string;
    refs: string[];
    /** How many records in all; a group names only the first ones. */
    count: number;
    /** What they come to, where the server knows it. */
    amountMinor?: string;
}

/** One line per cause: the server names each record and repeats the total on it. */
export function groupBlockers(blockers: readonly CloseBlockerWire[]): CloseBlockerGroup[] {
    const groups = new Map<string, CloseBlockerGroup>();
    for (const { code, ref, count, amountMinor } of blockers) {
        const group = groups.get(code) ?? { code, refs: [], count: 0, ...(amountMinor === undefined ? {} : { amountMinor }) };
        // The asset register names its records in one comma-separated reference.
        if (ref && !NO_REFS.has(code)) group.refs.push(...ref.split(', '));
        groups.set(code, group);
        group.count = Math.max(group.count, count ?? 0, blockers.filter((b) => b.code === code).length);
    }
    return [...groups.values()];
}

/** Where a person goes to clear a blocker: a tab of this page, or another one. */
export type CloseBlockerPlace = 'balances' | 'entries' | 'journals' | 'bills' | 'vat' | 'assets' | 'bank' | 'bankMatches' | 'payroll';
export function closeBlockerPlace(code: string): CloseBlockerPlace | null {
    if (code.startsWith('IMPORT_') || code === 'ITEM_PENDING') return 'balances';
    if (['REVERSAL_DUE', 'ADJUSTMENT_NOT_DECIDED', 'NOT_REMEASURED', 'RESULT_NOT_TRANSFERRED'].includes(code)) return 'entries';
    if (code === 'DRAFT_JOURNAL') return 'journals';
    if (code.startsWith('VIES_')) return 'vat';
    if (['VAT_NOT_CLAIMED', 'VAT_COST_CHANGED', 'VAT_YEAR_NOT_IN_COST', 'VAT_YEAR_COST_CHANGED', 'VAT_COST_IN_ASSET'].includes(code)) return 'bills';
    if (code.startsWith('VAT_') && code !== 'VAT_NOT_REGISTERED') return 'vat';
    if (code.startsWith('ASSET') || code.startsWith('DEPRECIATION_')) return 'assets';
    if (code === 'BANK_MATCH_NOT_APPROVED' || code === 'BANK_UNMATCH_NOT_APPROVED') return 'bankMatches';
    if (code.startsWith('BANK_') && code !== 'BANK_OTHER_CURRENCY') return 'bank';
    if (code.startsWith('PAY_RUN_') || code.startsWith('PAYROLL_')) return 'payroll';
    return null;
}

const blockersOfItem = (run: Pick<CloseRunWire, 'items'>, itemCode: string): readonly CloseBlockerWire[] =>
    run.items.find((i) => i.itemCode === itemCode)?.reading?.blockers ?? [];

export const CLOSE_BALANCE_KINDS = ['RECEIVABLE', 'PAYABLE', 'BANK'] as const;
export type CloseBalanceKind = (typeof CLOSE_BALANCE_KINDS)[number];

/** The foreign balances the month still has to value again. */
export function balancesToRemeasure(run: Pick<CloseRunWire, 'items'>): Array<{ kind: CloseBalanceKind; currency: string }> {
    return blockersOfItem(run, 'FX_REMEASUREMENT').flatMap(({ code, ref }) => {
        const [kindText, currency] = (ref ?? '').split(' ');
        const kind = CLOSE_BALANCE_KINDS.find((k) => k === kindText);
        return code === 'NOT_REMEASURED' && kind && currency ? [{ kind, currency }] : [];
    });
}
/** Entries of earlier months that are taken back in this one. */
export const hasDueReversals = (run: Pick<CloseRunWire, 'items'>) => run.items.some((i) => (i.reading?.blockers ?? []).some((b) => b.code === 'REVERSAL_DUE'));

/** The ledger accounts a close reads from their bank statements, so nobody states a balance for them. */
export const accountsReadFromBank = (reading: Pick<CloseReadingWire, 'figures' | 'blockers'> | null | undefined): string[] => [
    ...new Set([
        ...(reading?.figures ?? []).flatMap((f) => (f.figure === 'BANK_STATEMENT_BALANCE' && f.accountCode ? [f.accountCode] : [])),
        ...(reading?.blockers ?? []).flatMap((b) => (b.code === 'BANK_STATEMENT_MISSING' && b.ref ? [b.ref] : [])),
    ]),
].sort();

/** Every figure a line compares (`erp.close.figure.<code>`). */
export const CLOSE_FIGURES = [
    'ACCOUNT_BALANCE', 'BANK_STATEMENT_BALANCE', 'DEBITS_AND_CREDITS', 'VAT_MOVEMENT', 'ASSET_COST', 'ASSET_ACCUMULATED',
    'PAYROLL_NET_PAY', 'PAYROLL_INCOME_TAX', 'PAYROLL_STATE_INSURANCE', 'PAYROLL_SUPPLEMENTARY_PENSION', 'PAYROLL_PROFESSIONAL_PENSION', 'PAYROLL_HEALTH_INSURANCE',
    'PAYROLL_NET_DEDUCTIONS', 'PAYROLL_VOUCHER_TAX', 'PAYROLL_SEVERAL', 'PAYROLL_OTHER', 'GOODS_NOT_BILLED',
] as const;
export const closeFigureKey = (code: string) => CLOSE_FIGURES.find((c) => c === code) ?? 'generic';

// ─── Closing entries ──────────────────────────────────────────────────────

/** The kinds a month takes: the result is transferred only at the year's end. */
export const adjustmentKindsOf = (periodCode: string): ErpCloseAdjustmentKind[] =>
    ERP_CLOSE_ADJUSTMENT_KINDS.filter((k) => k !== 'CLOSING_TRANSFER' || isYearEndPeriod(periodCode));
export const isReversingKind = (kind: string) => (ERP_REVERSING_ADJUSTMENT_KINDS as readonly string[]).includes(kind);

export const CLOSE_ADJUSTMENT_VARIANT = { PROPOSED: 'info', POSTED: 'success', REJECTED: 'error', WITHDRAWN: 'neutral' } as const satisfies Record<string, StatusBadgeVariant>;
export const CLOSE_IMPORT_VARIANT = { PENDING_REVIEW: 'info', APPROVED: 'success', REJECTED: 'error', SUPERSEDED: 'neutral' } as const satisfies Record<string, StatusBadgeVariant>;
export const CLOSE_REOPENING_VARIANT = { REQUESTED: 'info', APPROVED: 'success', REJECTED: 'error', WITHDRAWN: 'neutral' } as const satisfies Record<string, StatusBadgeVariant>;
export const CLOSE_RUN_VARIANT = { OPEN: 'info', PROVISIONAL: 'warning', LOCKED: 'success', REOPENED: 'neutral' } as const satisfies Record<string, StatusBadgeVariant>;

/** A stored state's badge; one this build does not know stays neutral. */
export function closeVariant(map: Readonly<Record<string, StatusBadgeVariant>>, status: string): StatusBadgeVariant {
    return map[status] ?? 'neutral';
}
/** A stored code's message key, or the general sentence for one this build does not know. */
export const closeCodeKey = (known: Readonly<Record<string, unknown>> | readonly string[], code: string): string =>
    (Array.isArray(known) ? known.includes(code) : Object.hasOwn(known, code)) ? code : 'generic';

// ─── Closed lists of the decisions ────────────────────────────────────────

/** Why each kind of record is refused; the server holds the same lists. */
export const CLOSE_REJECTIONS = {
    import: ['WRONG_FIGURES', 'WRONG_MONTH', 'EVIDENCE_MISSING'],
    adjustment: ['WRONG_AMOUNT', 'WRONG_ACCOUNT', 'NOT_NEEDED', 'EVIDENCE_MISSING'],
    reopening: ['NOT_NEEDED', 'CORRECT_IN_OPEN_MONTH', 'EVIDENCE_MISSING'],
} as const;
/** Every way a record is finished (`erp.close.closed.<code>`). */
export const CLOSE_CLOSED_CODES = [
    'WRONG_FIGURES', 'WRONG_MONTH', 'EVIDENCE_MISSING', 'WRONG_AMOUNT', 'WRONG_ACCOUNT', 'NOT_NEEDED', 'CORRECT_IN_OPEN_MONTH', 'WITHDRAWN', 'REPLACED', 'NEWER_REVISION',
] as const;

/** The accounts each outside system is asked about: the control accounts of its kind. */
export const CLOSE_SOURCE_CONTROL: Readonly<Record<ErpExternalCloseSourceCode, string>> = { BANK: 'BANK', PAYROLL: 'PAYROLL', INVENTORY: 'INVENTORY' };

// ─── What a person types ──────────────────────────────────────────────────

/** An amount as a Bulgarian or an English reader writes it, in the API's spelling. */
export const closeAmountInput = (text: string) => text.trim().replace(/\s+/g, '').replace(',', '.');
/** A stated balance, by the server's own rule: it may exceed what one journal holds. */
export const isCloseBalance = (text: string) => parseBalanceMinor(closeAmountInput(text)) !== null;
/** A document reference: starts with a letter or a digit, at most 120 signs. */
export const isCloseRef = (text: string) => /^[\p{L}\p{N}][\p{L}\p{N} ._:/#№-]{0,119}$/u.test(text.trim());

/** An amount of minor units as the pages print it; zero is a figure and is printed as one. */
export function closeMoney(minor: string, currency: string, locale: string): string {
    const text = minorAsText(BigInt(minor));
    try {
        return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(Number(text));
    } catch {
        return `${text} ${currency}`;
    }
}

/** The first day after a month, where an accrual is taken back unless the person says otherwise. */
export function dayAfterMonth(periodCode: string): string {
    const [year, month] = periodCode.split('-').map(Number);
    return month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, '0')}-01`;
}

// ─── Refusals ─────────────────────────────────────────────────────────────

/** Every refusal the pages have a sentence for (`erp.close.refusal.<code>`). */
export const CLOSE_REFUSALS = [
    'ERP_STALE_VERSION', 'ERP_COMMAND_REUSED', 'ERP_FIELD_INVALID', 'ERP_AMOUNT_INVALID', 'ERP_PERSON_REQUIRED', 'ERP_SECRET_REFUSED', 'ERP_BOOK_ARCHIVED',
    'ERP_POSTING_PAUSED', 'ERP_ACCOUNT_NOT_POSTABLE', 'ERP_ACCOUNT_CURRENCY', 'ERP_CONTROL_ACCOUNT_PROTECTED', 'ERP_DIMENSION_REQUIRED', 'ERP_DIMENSION_INVALID',
    'ERP_PERIOD_CLOSED', 'ERP_PERIOD_NOT_OPEN', 'ERP_PERIOD_EARLIER_OPEN', 'ERP_PERIOD_NOT_CLOSED', 'ERP_PERIOD_LATER_CLOSED', 'ERP_PERIOD_NEEDS_CLOSE_RUN',
    'ERP_CLOSE_ASSIGNEE_UNKNOWN', 'ERP_PERSON_WITHOUT_SEAT', 'ERP_CLOSE_RUN_OPEN', 'ERP_CLOSE_RUN_FINISHED', 'ERP_CLOSE_ITEM_NOT_APPLICABLE', 'ERP_CLOSE_SOURCE_UNRESOLVED', 'ERP_CLOSE_NOT_FROZEN',
    'ERP_CLOSE_SELF_APPROVAL', 'ERP_CLOSE_APPROVER_OWNER_ONLY', 'ERP_CLOSE_NOT_CURRENT', 'ERP_CLOSE_TOO_LARGE', 'ERP_CLOSE_IMPORT_ACCOUNT', 'ERP_CLOSE_IMPORT_RECONCILED',
    'ERP_CLOSE_IMPORT_STOCK_LIVE', 'ERP_STOCK_NOT_COSTED', 'ERP_CLOSE_IMPORT_DAY', 'ERP_CLOSE_IMPORT_STATE', 'ERP_CLOSE_IMPORT_SELF_APPROVAL', 'ERP_CLOSE_ADJUSTMENT_JOURNAL_WRITTEN', 'ERP_CLOSE_ADJUSTMENT_STATE', 'ERP_CLOSE_NOT_PROPOSER', 'ERP_CLOSE_ADJUSTMENT_OUTDATED',
    'ERP_CLOSE_ADJUSTMENT_SELF_APPROVAL', 'ERP_CLOSE_ADJUSTMENT_DISCARDED', 'ERP_CLOSE_ADJUSTMENT_AWAITS_JOURNAL', 'ERP_CLOSE_ACCOUNT_UNKNOWN', 'ERP_CLOSE_ACCOUNT_CONTROL',
    'ERP_CLOSE_ADJUSTMENT_UNBALANCED', 'ERP_CLOSE_ACCOUNT_LINE', 'ERP_CLOSE_RATE_MISSING', 'ERP_CLOSE_VALUATION_MISSING', 'ERP_CLOSE_RESULT_ACCOUNT',
    'ERP_CLOSE_NOTHING_TO_TRANSFER', 'ERP_CLOSE_TRANSFER_DIMENSION_MISSING', 'ERP_CLOSE_TRANSFER_DIMENSION_OFF', 'ERP_CLOSE_REVERSAL_DAY', 'ERP_CLOSE_REVERSAL_CURRENCY', 'ERP_CLOSE_RATE_INVALID', 'ERP_CLOSE_NOT_YEAR_END', 'ERP_REOPENING_WAITING',
    'ERP_REOPENING_STATE', 'ERP_REOPENING_SELF_APPROVAL', 'ERP_REOPENING_NOT_REQUESTER', 'ERP_CLOSE_PAYROLL_IN_ERP', 'NO_ANSWER',
] as const;
export type CloseRefusal = (typeof CLOSE_REFUSALS)[number];
export const closeRefusalKey = (reason: string | null | undefined): CloseRefusal | 'generic' => CLOSE_REFUSALS.find((r) => r === reason) ?? 'generic';

/** The accounts or currencies a refusal names, to be told beside its sentence. */
export function closeRefusalNames(details: Readonly<Record<string, unknown>> | null): string[] {
    const list = [details?.currencies, details?.accountCodes, details?.latest === undefined ? undefined : [details.latest]].find(Array.isArray);
    return ((list ?? []) as unknown[]).filter((v): v is string => typeof v === 'string').slice(0, 20);
}
