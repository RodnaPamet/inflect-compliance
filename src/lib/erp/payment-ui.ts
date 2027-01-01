/**
 * What the ERP payment batch screens share (Inflect Business P21): the paths
 * they read, how a state is shown, what a payment or a batch needs next, and
 * how the batch form becomes the body the API takes. Every amount on screen
 * is the server's decimal text, never added up here. The checks below spare a
 * round trip; the server checks again and its refusal is what counts.
 *
 * Client-safe: type imports only from the server.
 */
import type { ErpPaymentBatchView, listErpPaymentBatches } from '@/app-layer/usecases/erp/payment-batches';
import type { ErpPaymentLineView } from '@/app-layer/usecases/erp/payment-notices';
import type { ErpPayableItem } from '@/app-layer/usecases/erp/payment-payables';
import { minorAsText, parseAmountMinor } from './ledger';
import { ERP_LEDGER_PAGE_SIZE, newErpCommandId, type Wire } from './ledger-ui';
import { ERP_PAYMENT_RELEASE_ACTIVE } from './payment-brake';
import {
    ERP_BATCH_KINDS,
    ERP_BATCH_LINES_MAX,
    ERP_BATCH_STATUSES,
    ERP_HOLD_CONFLICT,
    ERP_LINE_REJECT_CODES,
    ERP_LINE_RETRYABLE,
    ERP_LINE_SETTLEABLE,
    ERP_PROVIDER_SETTLED,
    bankFileStands,
    type ErpBatchKind,
    type ErpBatchStatus,
    type ErpLineState,
} from './payments';

export type PaymentBatchWire = Wire<ErpPaymentBatchView>;
export type PaymentBatchLineWire = NonNullable<PaymentBatchWire['lines']>[number];
export type PaymentBatchesPage = Wire<Awaited<ReturnType<typeof listErpPaymentBatches>>>;
export type PaymentBatchRow = PaymentBatchesPage['items'][number];
export type PayableItemWire = Wire<ErpPayableItem>;
export interface PaymentBatchAnswer {
    batch: PaymentBatchWire;
}
export interface PaymentLineNotices {
    payment: Wire<ErpPaymentLineView>;
    notices: Array<{
        id: string;
        source: string;
        state: string;
        code: string | null;
        at: string;
        evidenceRef: string | null;
        outcome: string;
        recordedByUserId: string | null;
        recordedAt: string;
    }>;
}

type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'error';

export const PAYMENT_BATCH_STATUS_VARIANT: Record<ErpBatchStatus, Tone> = {
    PREPARED: 'neutral',
    SUBMITTED: 'warning',
    APPROVED: 'info',
    RELEASED: 'info',
    CANCELLED: 'neutral',
};
/** Only money the bank statement shows is green. */
export const PAYMENT_LINE_STATE_VARIANT: Record<ErpLineState, Tone> = {
    PREPARED: 'neutral',
    DISPATCHED: 'info',
    UNKNOWN: 'warning',
    ACCEPTED: 'info',
    REJECTED: 'error',
    SETTLED: 'success',
    RETURNED: 'error',
    WITHDRAWN: 'neutral',
};

/** Refusals that mean the batch on screen is out of date: it is read again and the person acts again. */
export const PAYMENT_RELOAD_REASONS: ReadonlySet<string | null> = new Set([
    'ERP_STALE_VERSION',
    'ERP_PAYMENT_CONTENT_CHANGED',
    'ERP_PAYMENT_ALREADY_DECIDED',
    'ERP_PAYMENT_ALREADY_RELEASED',
    'ERP_PAYMENT_BATCH_STATE',
    'ERP_PAYMENT_APPROVAL_EXPIRED',
]);

function oneOf<T extends string>(list: readonly T[], value: unknown): T | undefined {
    return (list as readonly unknown[]).includes(value) ? (value as T) : undefined;
}
/** A filter value the URL asked for, or none. */
export const batchStatusOf = (value: unknown): ErpBatchStatus | undefined => oneOf(ERP_BATCH_STATUSES, value);
export const batchKindOf = (value: unknown): ErpBatchKind | undefined => oneOf(ERP_BATCH_KINDS, value);

// ─── Paths, relative to the tenant API ────────────────────────────────────

function query(params: Record<string, string | null | undefined>): string {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
    return `?${q.toString()}`;
}

/** A book's payment batches, newest first, a page at a time. */
export function paymentBatchesPath(bookId: string, filter: { status?: unknown; kind?: unknown }, cursor?: string | null): string {
    return `/erp/books/${bookId}/payment-batches${query({
        status: batchStatusOf(filter.status),
        kind: batchKindOf(filter.kind),
        limit: String(ERP_LEDGER_PAGE_SIZE),
        cursor,
    })}`;
}
export const paymentBatchPath = (batchId: string): string => `/erp/payment-batches/${batchId}`;
export const paymentNoticesPath = (instructionId: string): string => `/erp/payment-instructions/${instructionId}/notices`;

/** What a book may pay in one currency, oldest first. */
export function payableItemsPath(bookId: string, currency: string, kind: ErpBatchKind, cursor?: string | null): string {
    return `/erp/books/${bookId}/payable-items${query({ currency, kind, limit: String(ERP_LEDGER_PAGE_SIZE), cursor })}`;
}

// ─── What comes next ──────────────────────────────────────────────────────

export type LineNext =
    | 'uploadFile'
    | 'waitBank'
    | 'waitProvider'
    | 'held'
    | 'conflict'
    | 'waitStatement'
    | 'providerSettled'
    | 'payAgain'
    | 'madeAgain'
    | null;

/** Whether the batch's bank file may not be sent any more: one of its payments failed, went quiet, was paid or is paid again elsewhere. */
export function fileClosed(batch: Pick<PaymentBatchWire, 'dispatch' | 'lines'>): boolean {
    return batch.dispatch?.channel === 'BANK_FILE' && batch.lines !== null && !bankFileStands(batch.lines.map((l) => ({ state: l.state, retried: l.retriedByInstructionId !== null })));
}

/** What one payment waits for, or what a person has to do about it. */
export function lineNextStep(line: Pick<PaymentBatchLineWire, 'state' | 'stateCode' | 'retriedByInstructionId'>, byFile: boolean, closed = false): LineNext {
    switch (line.state) {
        case 'DISPATCHED':
            return !byFile ? 'waitProvider' : closed ? 'waitBank' : 'uploadFile';
        case 'UNKNOWN':
            return line.stateCode === ERP_HOLD_CONFLICT ? 'conflict' : 'held';
        case 'ACCEPTED':
            return line.stateCode === ERP_PROVIDER_SETTLED ? 'providerSettled' : 'waitStatement';
        case 'REJECTED':
        case 'RETURNED':
            return line.retriedByInstructionId ? 'madeAgain' : 'payAgain';
        default:
            return null;
    }
}

export type BatchNext =
    | 'submit'
    | 'returned'
    | 'ownPrepared'
    | 'approve'
    | 'secondApproval'
    | 'otherApproves'
    | 'expired'
    | 'ownPreparedRelease'
    | 'release'
    | 'otherReleases'
    | 'paused'
    | null;

/** Why the batch waits, for this reader. The buttons come from the server's `can`; this says why there is none. */
export function batchNextStep(batch: PaymentBatchWire, viewerId: string | null): BatchNext {
    const mine = viewerId !== null && batch.preparedByUserIds.includes(viewerId);
    if (batch.status === 'PREPARED') {
        // Sending it back moved the revision on by one; a change after that moves it again.
        const last = batch.approvals[0];
        if (last?.decision === 'RETURN' && last.revision === batch.revision - 1) return 'returned';
        return batch.can.submit ? 'submit' : null;
    }
    if (batch.status === 'SUBMITTED') {
        if (batch.can.approve) return 'approve';
        if (mine) return 'ownPrepared';
        const approvedByMe = batch.approvals.some((a) => a.current && a.decision === 'APPROVE' && a.approverUserId === viewerId);
        return approvedByMe ? 'secondApproval' : 'otherApproves';
    }
    if (batch.status === 'APPROVED') {
        if (batch.approvalExpired) return 'expired';
        if (batch.can.release) return 'release';
        if (!ERP_PAYMENT_RELEASE_ACTIVE) return 'paused';
        return mine ? 'ownPreparedRelease' : 'otherReleases';
    }
    return null;
}

/** A provider's word is taken over a person's until the payment is held; a file has no other source. */
export function mayRecordNotice(batch: PaymentBatchWire, line: Pick<PaymentBatchLineWire, 'state'>): boolean {
    if (!batch.can.recordNotice || !batch.dispatch) return false;
    if (batch.dispatch.channel === 'PROVIDER') return line.state === 'UNKNOWN';
    return ['DISPATCHED', 'UNKNOWN', 'ACCEPTED', 'REJECTED'].includes(line.state);
}

/** Whether a payment that left may still be tied to the bank statement by hand. */
export function mayLinkSettlement(batch: PaymentBatchWire, line: Pick<PaymentBatchLineWire, 'state'>): boolean {
    return batch.can.settle && ERP_LINE_SETTLEABLE.includes(line.state);
}

/** Whether a failed payment may be made again: only in a new batch, and once. */
export function mayPayAgain(line: Pick<PaymentBatchLineWire, 'state' | 'retriedByInstructionId'>, prepare: boolean): boolean {
    return prepare && (ERP_LINE_RETRYABLE as readonly string[]).includes(line.state) && line.retriedByInstructionId === null;
}

const KNOWN_STATE_CODES = [...ERP_LINE_REJECT_CODES, 'NO_ANSWER', ERP_HOLD_CONFLICT, ERP_PROVIDER_SETTLED, 'PROVIDER_REFUSED', 'EDITED_OUT', 'BATCH_CANCELLED', 'RESTORE_UNCERTAIN'] as const;
export type KnownStateCode = (typeof KNOWN_STATE_CODES)[number];
/** A code the screens have words for; any other is a bank's own and is shown as it came. */
export function knownStateCode(code: string | null): KnownStateCode | null {
    return code === null ? null : (oneOf(KNOWN_STATE_CODES, code) ?? null);
}

/** What the usual bank refusal codes (ISO 20022) mean, in the words the screens have. */
const BANK_CODE_MEANS: Readonly<Record<string, KnownStateCode>> = {
    AC01: 'WRONG_ACCOUNT', AC04: 'ACCOUNT_CLOSED', AC06: 'REFUSED_BY_BANK', AM04: 'NO_FUNDS', BE01: 'NAME_MISMATCH', MS03: 'REFUSED_BY_BANK',
};
/** What to say about a code: our words, a bank's own code after them, or that code alone. */
export function stateCodeWords(code: string | null, wordsOf: (known: KnownStateCode) => string): string | null {
    const known = knownStateCode(code);
    if (code === null || known) return known && wordsOf(known);
    const means = Object.hasOwn(BANK_CODE_MEANS, code) ? BANK_CODE_MEANS[code] : null;
    return means ? `${wordsOf(means)} (${code})` : code;
}

/** An account's last digits (`•••• 1234`), the only part of it a screen ever holds. */
export function accountTailText(tail: string | null): string | null {
    return tail ? `•••• ${tail}` : null;
}

// ─── The batch form ───────────────────────────────────────────────────────

export type NotPayable = 'NO_PAYEE' | 'DISPUTED' | 'IN_PAYMENTS';

/** Why an item cannot be chosen, or null when it can. */
export function whyNotPayable(item: Pick<PayableItemWire, 'payees' | 'disputed' | 'remaining'>): NotPayable | null {
    if (item.disputed) return 'DISPUTED';
    if (parseAmountMinor(item.remaining) === null) return 'IN_PAYMENTS';
    return item.payees.length === 0 ? 'NO_PAYEE' : null;
}

export interface PayeeChoice {
    id: string;
    name: string;
    accountTail: string | null;
}

/** A payment the form opens with: one of the batch being edited, or a failed one to make again. */
export interface PaymentSeed {
    key: string;
    itemId: string;
    label: string | null;
    disputed: boolean;
    payee: PayeeChoice;
    amount: string;
    remittance: string;
    retryOfInstructionId: string | null;
    /** The batch being edited already holds it, so what is left of the item is beside it, not its cap. */
    held: boolean;
}

/** One thing the form offers to pay. */
export interface PaymentChoice {
    key: string;
    itemId: string;
    label: string | null;
    supplierId: string | null;
    dueDay: string | null;
    disputed: boolean;
    payees: PayeeChoice[];
    /** What may still be paid, or null when the server alone can say. */
    remaining: string | null;
    failed: PayableItemWire['failed'];
    blocked: NotPayable | null;
}

export interface PaymentFormLine {
    key: string;
    payeeId: string;
    amount: string;
    remittance: string;
    retryOfInstructionId: string;
}

export interface PaymentForm {
    kind: ErpBatchKind;
    bankAccountId: string;
    executionDay: string;
    lines: PaymentFormLine[];
}

/** The lines of a batch as the edit form opens with them. */
export function seedsOfBatch(lines: readonly PaymentBatchLineWire[]): PaymentSeed[] {
    return lines
        .filter((l) => l.state === 'PREPARED')
        .map((l) => ({
            key: `held:${l.id}`,
            itemId: (l.openItemId ?? l.obligationId) as string,
            label: l.itemLabel,
            disputed: l.itemDisputed,
            payee: { id: l.payee.id, name: l.payee.name ?? '', accountTail: l.payee.accountTail },
            amount: l.amount,
            remittance: l.remittance,
            retryOfInstructionId: l.retryOfInstructionId,
            held: true,
        }));
}

/** A failed payment as a new batch opens with it. */
export function seedOfFailedLine(line: PaymentBatchLineWire): PaymentSeed {
    return {
        key: `again:${line.id}`,
        itemId: (line.openItemId ?? line.obligationId) as string,
        label: line.itemLabel,
        disputed: line.itemDisputed,
        payee: { id: line.payee.id, name: line.payee.name ?? '', accountTail: line.payee.accountTail },
        amount: line.amount,
        remittance: line.remittance,
        retryOfInstructionId: line.id,
        held: false,
    };
}

export function formLineOfSeed(seed: PaymentSeed): PaymentFormLine {
    return { key: seed.key, payeeId: seed.payee.id, amount: seed.amount, remittance: seed.remittance, retryOfInstructionId: seed.retryOfInstructionId ?? '' };
}

/** What the form offers: the payments it opened with, then everything else still to pay. */
export function paymentChoices(seeds: readonly PaymentSeed[], items: readonly PayableItemWire[]): PaymentChoice[] {
    const byId = new Map(items.map((i) => [i.itemId, i]));
    const seeded = new Set(seeds.map((s) => s.itemId));
    const own = seeds.map((s): PaymentChoice => {
        const item = byId.get(s.itemId);
        // A held payment keeps the account it names; a new one takes only a verified account.
        const payees = !item ? [s.payee] : s.held && !item.payees.some((p) => p.id === s.payee.id) ? [s.payee, ...item.payees] : item.payees;
        return {
            key: s.key,
            itemId: s.itemId,
            label: s.label,
            supplierId: item?.supplierId ?? null,
            dueDay: item?.dueDay ?? null,
            disputed: s.disputed || (item?.disputed ?? false),
            payees,
            remaining: s.held ? null : (item?.remaining ?? null),
            // A held payment already says which one it replaces.
            failed: s.held ? [] : (item?.failed ?? []),
            blocked: s.held || !item ? null : whyNotPayable(item),
        };
    });
    const rest = items
        .filter((i) => !seeded.has(i.itemId))
        .map((i): PaymentChoice => ({
            key: i.itemId,
            itemId: i.itemId,
            label: i.label,
            supplierId: i.supplierId,
            dueDay: i.dueDay,
            disputed: i.disputed,
            payees: i.payees,
            remaining: i.remaining,
            failed: i.failed,
            blocked: whyNotPayable(i),
        }));
    return [...own, ...rest];
}

/** What choosing an item starts with: all that remains, its only verified account and its failed payment, if any. */
export function startingPaymentLine(choice: PaymentChoice): PaymentFormLine {
    return {
        key: choice.key,
        payeeId: choice.payees.length === 1 ? choice.payees[0].id : '',
        amount: choice.remaining ?? '',
        remittance: choice.label ?? '',
        retryOfInstructionId: choice.failed[0]?.instructionId ?? '',
    };
}

export type PaymentFormMissing = 'bankAccount' | 'executionDay' | 'lines' | 'tooManyLines' | 'blocked' | 'payee' | 'amount' | 'tooMuch' | 'remittance';

export interface PaymentBodyLine {
    openItemId?: string;
    obligationId?: string;
    payeeId: string;
    amount: string;
    remittance: string;
    retryOfInstructionId?: string;
}

/** The form as the API takes it, or the first thing it still needs and the line it is about. */
export function paymentFormBody(
    form: PaymentForm,
    choices: readonly PaymentChoice[],
): { ok: true; body: { executionDay: string; lines: PaymentBodyLine[] } } | { ok: false; missing: PaymentFormMissing; key: string | null } {
    const need = (missing: PaymentFormMissing, key: string | null = null) => ({ ok: false as const, missing, key });
    if (!form.bankAccountId) return need('bankAccount');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.executionDay)) return need('executionDay');
    if (form.lines.length === 0) return need('lines');
    if (form.lines.length > ERP_BATCH_LINES_MAX) return need('tooManyLines');
    const byKey = new Map(choices.map((c) => [c.key, c]));
    const lines: PaymentBodyLine[] = [];
    for (const line of form.lines) {
        const choice = byKey.get(line.key);
        if (!choice || choice.blocked) return need('blocked', line.key);
        if (!choice.payees.some((p) => p.id === line.payeeId)) return need('payee', line.key);
        const minor = parseAmountMinor(line.amount.trim());
        if (minor === null) return need('amount', line.key);
        const left = choice.remaining === null ? null : (parseAmountMinor(choice.remaining) ?? 0);
        if (left !== null && minor > left) return need('tooMuch', line.key);
        const remittance = line.remittance.trim();
        if (!remittance) return need('remittance', line.key);
        lines.push({
            ...(form.kind === 'SUPPLIER' ? { openItemId: choice.itemId } : { obligationId: choice.itemId }),
            payeeId: line.payeeId,
            amount: minorAsText(minor),
            remittance,
            ...(line.retryOfInstructionId ? { retryOfInstructionId: line.retryOfInstructionId } : {}),
        });
    }
    return { ok: true, body: { executionDay: form.executionDay, lines } };
}

/** A command id with what it was sent for. */
export interface SentCommand {
    id: string;
    input: string;
}
/** The id a command goes out under: the same one while the same thing is sent again, a new one once it changes. */
export function paymentCommandFor(last: SentCommand | null, prefix: string, input: unknown): SentCommand {
    const text = JSON.stringify(input);
    return last && last.input === text ? last : { id: newErpCommandId(prefix), input: text };
}

/** The bank cannot have said something later than now. Asked when a person sends, never while rendering. */
export function isLaterThanNow(at: Date): boolean {
    return at.getTime() > Date.now();
}
