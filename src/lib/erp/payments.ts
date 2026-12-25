/**
 * What a payment batch is, as pure rules (Inflect Business P21): its closed
 * lists, the content an approver approves, the limits it is held to and what
 * a bank's word does to one line. No database, no clock, no Node built-in, so
 * a screen may read it.
 *
 * @module lib/erp/payments
 */

export const ERP_PAYEE_KINDS = ['SUPPLIER', 'TAX_AUTHORITY', 'EMPLOYEE', 'OTHER'] as const;
export type ErpPayeeKind = (typeof ERP_PAYEE_KINDS)[number];
export const ERP_PAYEE_STATUSES = ['PENDING', 'VERIFIED', 'REJECTED', 'RETIRED'] as const;
export type ErpPayeeStatus = (typeof ERP_PAYEE_STATUSES)[number];
/** How an account was confirmed. Never "the invoice says so". */
export const ERP_PAYEE_VERIFY_METHODS = ['CALL_BACK_KNOWN_NUMBER', 'SIGNED_CONTRACT', 'BANK_CONFIRMATION', 'OFFICIAL_REGISTER'] as const;
export type ErpPayeeVerifyMethod = (typeof ERP_PAYEE_VERIFY_METHODS)[number];
export const ERP_PAYEE_REJECT_CODES = ['NOT_CONFIRMED', 'WRONG_ACCOUNT', 'WRONG_HOLDER', 'SUSPECTED_FRAUD', 'OTHER'] as const;
export const ERP_PAYEE_RETIRE_CODES = ['ACCOUNT_CHANGED', 'NO_LONGER_PAID', 'SUSPECTED_FRAUD', 'ENTERED_IN_ERROR'] as const;

export const ERP_OBLIGATION_KINDS = ['TAX', 'PAYROLL'] as const;
export type ErpObligationKind = (typeof ERP_OBLIGATION_KINDS)[number];
export const ERP_OBLIGATION_STATUSES = ['PROPOSED', 'APPROVED', 'REJECTED', 'WITHDRAWN'] as const;

export const ERP_BATCH_KINDS = ['SUPPLIER', 'TAX', 'PAYROLL'] as const;
export type ErpBatchKind = (typeof ERP_BATCH_KINDS)[number];
export const ERP_BATCH_STATUSES = ['PREPARED', 'SUBMITTED', 'APPROVED', 'RELEASED', 'CANCELLED'] as const;
export type ErpBatchStatus = (typeof ERP_BATCH_STATUSES)[number];
export const ERP_BATCH_RETURN_CODES = ['WRONG_AMOUNT', 'WRONG_PAYEE', 'WRONG_DAY', 'NOT_DUE', 'NEEDS_EVIDENCE', 'OTHER'] as const;
export const ERP_BATCH_CANCEL_CODES = ['NOT_NEEDED', 'PREPARED_IN_ERROR', 'APPROVAL_EXPIRED', 'OTHER'] as const;
/** The most payments one batch holds. */
export const ERP_BATCH_LINES_MAX = 200;

export const ERP_PAYMENT_CHANNELS = ['BANK_FILE', 'PROVIDER'] as const;
export type ErpPaymentChannel = (typeof ERP_PAYMENT_CHANNELS)[number];
/**
 * How a batch of this kind may leave: a tax payment's file is not confirmed
 * with a bank yet. A payroll batch may pay the tax authority too, when the
 * amount would tell what somebody earns.
 */
export function releaseChannelsOf(kind: ErpBatchKind, paysTaxAuthority = false): readonly ErpPaymentChannel[] {
    return kind === 'TAX' || paysTaxAuthority ? ['PROVIDER'] : ERP_PAYMENT_CHANNELS;
}

export const ERP_LINE_STATES = ['PREPARED', 'DISPATCHED', 'UNKNOWN', 'ACCEPTED', 'REJECTED', 'SETTLED', 'RETURNED', 'WITHDRAWN'] as const;
export type ErpLineState = (typeof ERP_LINE_STATES)[number];
/** A line that holds its amount: it is, or may be, on its way. */
export const ERP_LINE_RESERVING: readonly ErpLineState[] = ['PREPARED', 'DISPATCHED', 'UNKNOWN', 'ACCEPTED'];
/** A line whose item may be paid again, by a new line in a new batch. */
export const ERP_LINE_RETRYABLE: readonly ErpLineState[] = ['REJECTED', 'RETURNED'];
/** States cash can still settle. */
export const ERP_LINE_SETTLEABLE: readonly ErpLineState[] = ['DISPATCHED', 'UNKNOWN', 'ACCEPTED', 'REJECTED'];
/**
 * Whether a bank file still says what is to be paid. A bank pays every line of
 * a file it is given, so once one line failed, went quiet, was paid or is paid
 * again elsewhere, sending the file again would pay something twice.
 */
export function bankFileStands(lines: readonly { readonly state: ErpLineState; readonly retried: boolean }[]): boolean {
    return lines.length > 0 && lines.every((l) => (l.state === 'DISPATCHED' || l.state === 'ACCEPTED') && !l.retried);
}

/** A sum for an audit row, or nothing for pay: one line of it is one salary. */
export function auditMoney(batchKind: string, sums: Record<string, string>): Record<string, string> {
    return batchKind === 'PAYROLL' ? {} : sums;
}

export const ERP_NOTICE_STATES = ['ACCEPTED', 'REJECTED', 'SETTLED'] as const;
export type ErpNoticeState = (typeof ERP_NOTICE_STATES)[number];
export type ErpNoticeOutcome = 'APPLIED' | 'NO_CHANGE' | 'STALE' | 'CONFLICT';
/** Why a line is unknown, or what the provider said beside an acceptance. */
export const ERP_HOLD_NO_ANSWER = 'NO_ANSWER';
export const ERP_HOLD_CONFLICT = 'CONFLICTING_NOTICES';
export const ERP_PROVIDER_SETTLED = 'PROVIDER_SETTLED';
/** Why a person says a payment was refused. */
export const ERP_LINE_REJECT_CODES = ['ACCOUNT_CLOSED', 'WRONG_ACCOUNT', 'NAME_MISMATCH', 'NO_FUNDS', 'REFUSED_BY_BANK', 'NEVER_RECEIVED', 'OTHER'] as const;

/** One line as its approver approves it. */
export interface ApprovedLine {
    readonly position: number;
    readonly itemKind: 'OPEN_ITEM' | 'OBLIGATION';
    readonly itemId: string;
    readonly payeeId: string;
    readonly payeeName: string;
    readonly payeeAccount: string;
    readonly payeeBic: string;
    readonly amountMinor: number;
    readonly endToEndRef: string;
    readonly remittance: string;
}
export interface ApprovedContent {
    readonly batchId: string;
    readonly revision: number;
    readonly kind: ErpBatchKind;
    readonly bankAccountId: string;
    readonly currency: string;
    readonly executionDay: string;
    readonly lines: readonly ApprovedLine[];
}

/**
 * The content an approval signs: every recipient with its real account, each
 * amount, the currency and the day. Hashed by the caller; a line in another
 * order is the same content.
 */
export function approvedContentOf(input: ApprovedContent): Record<string, unknown> {
    const lines = [...input.lines].sort((a, b) => a.position - b.position);
    return {
        contract: 'erp-payment-batch/1',
        batchId: input.batchId, revision: input.revision, kind: input.kind, bankAccountId: input.bankAccountId,
        currency: input.currency, executionDay: input.executionDay,
        count: lines.length, totalMinor: lines.reduce((n, l) => n + l.amountMinor, 0),
        lines: lines.map((l) => ({
            position: l.position, itemKind: l.itemKind, itemId: l.itemId, payeeId: l.payeeId, payeeName: l.payeeName, payeeAccount: l.payeeAccount,
            payeeBic: l.payeeBic, amountMinor: l.amountMinor, endToEndRef: l.endToEndRef, remittance: l.remittance,
        })),
    };
}

export interface PaymentLimit {
    readonly instructionMaxMinor: number;
    readonly batchMaxMinor: number;
    readonly dayMaxMinor: number;
    readonly secondApproverFromMinor: number | null;
}
export type LimitRefusal = 'ERP_PAYMENT_LINE_LIMIT' | 'ERP_PAYMENT_BATCH_LIMIT' | 'ERP_PAYMENT_DAY_LIMIT';

/**
 * What a batch breaks, or how many people must approve it. The second approver
 * is asked for once what one approver alone lets out of the account that day
 * would reach the threshold, so splitting a payment does not avoid them.
 */
export function limitDecision(
    limit: PaymentLimit, lines: readonly number[], otherBatchesThatDayMinor: number, onOneApprovalThatDayMinor = 0,
): { ok: true; requiredApprovals: 1 | 2 } | { ok: false; reason: LimitRefusal } {
    const total = lines.reduce((n, a) => n + a, 0);
    if (lines.some((a) => a > limit.instructionMaxMinor)) return { ok: false, reason: 'ERP_PAYMENT_LINE_LIMIT' };
    if (total > limit.batchMaxMinor) return { ok: false, reason: 'ERP_PAYMENT_BATCH_LIMIT' };
    if (total + otherBatchesThatDayMinor > limit.dayMaxMinor) return { ok: false, reason: 'ERP_PAYMENT_DAY_LIMIT' };
    return { ok: true, requiredApprovals: limit.secondApproverFromMinor !== null && total + onOneApprovalThatDayMinor >= limit.secondApproverFromMinor ? 2 : 1 };
}

export interface LineStanding {
    readonly state: ErpLineState;
    readonly stateCode: string | null;
    /** When the newest applied notice was made, or null. */
    readonly lastNoticeAt: Date | null;
}
export interface NoticeFacts {
    readonly state: ErpNoticeState;
    readonly code: string | null;
    readonly at: Date;
    /** A person's evidence settles a line nobody was sure of; a provider's word does not. */
    readonly byPerson: boolean;
}
export interface NoticeDecision {
    readonly outcome: ErpNoticeOutcome;
    readonly state: ErpLineState;
    readonly stateCode: string | null;
}

/**
 * What one notice does to one line.
 *
 * Cash is the only settlement: a provider's SETTLED is an acceptance with a
 * code, and a line cash settled is moved by no notice. An acceptance after a
 * rejection means one of the two is wrong, and the item may already be in a
 * new batch, so the line is HELD and the retry with it. An older notice than
 * the last one applied changes nothing, whoever says it; only on a line nobody
 * is sure of does a person's evidence count whenever it was made.
 */
export function noticeDecision(line: LineStanding, notice: NoticeFacts): NoticeDecision {
    const stay = (outcome: ErpNoticeOutcome): NoticeDecision => ({ outcome, state: line.state, stateCode: line.stateCode });
    if (line.state === 'PREPARED' || line.state === 'WITHDRAWN') return stay('CONFLICT');
    if (line.state === 'SETTLED' || line.state === 'RETURNED') return stay(notice.state === 'REJECTED' ? 'CONFLICT' : 'NO_CHANGE');
    if (line.state === 'UNKNOWN' && line.stateCode === ERP_HOLD_CONFLICT && !notice.byPerson) return stay('CONFLICT');
    // "The bank never received it" and "it was accepted" contradict each other
    // whichever was said first, so the older word is not just late.
    if (line.state === 'REJECTED' && line.stateCode === 'NEVER_RECEIVED' && notice.state !== 'REJECTED') {
        return { outcome: 'CONFLICT', state: 'UNKNOWN', stateCode: ERP_HOLD_CONFLICT };
    }
    const settlesDoubt = notice.byPerson && line.state === 'UNKNOWN';
    if (line.lastNoticeAt && notice.at.getTime() < line.lastNoticeAt.getTime() && !settlesDoubt) return stay('STALE');
    if (notice.state === 'REJECTED') {
        if (line.state === 'REJECTED') return stay('NO_CHANGE');
        return { outcome: 'APPLIED', state: 'REJECTED', stateCode: notice.code ?? 'OTHER' };
    }
    if (line.state === 'REJECTED') return { outcome: 'CONFLICT', state: 'UNKNOWN', stateCode: ERP_HOLD_CONFLICT };
    const code = notice.state === 'SETTLED' ? ERP_PROVIDER_SETTLED : null;
    if (line.state === 'ACCEPTED' && (code === null || line.stateCode === code)) return stay('NO_CHANGE');
    return { outcome: 'APPLIED', state: 'ACCEPTED', stateCode: code };
}

/** How far a dispatch with no recorded answer is past waiting for one. */
export const ERP_DISPATCH_GRACE_MS = 2 * 60 * 1000;
export type ErpDispatchState = 'SENDING' | 'SENT' | 'REFUSED' | 'UNKNOWN';
/** A dispatch still sending past its grace died with its process: unknown. */
export function effectiveDispatchState(stored: ErpDispatchState, createdAt: Date, now: Date): ErpDispatchState {
    return stored === 'SENDING' && now.getTime() - createdAt.getTime() > ERP_DISPATCH_GRACE_MS ? 'UNKNOWN' : stored;
}

/** An end-to-end reference: the batch's number, revision and line, and its own tail. */
export function endToEndRefOf(batchNumber: number, position: number, unique: string): string {
    return `P${batchNumber}-${position}-${unique.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12).padEnd(8, '0')}`.slice(0, 35);
}
