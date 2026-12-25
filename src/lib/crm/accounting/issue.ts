/**
 * Issuing an invoice through an accounting connection (Inflect Business
 * P07.3): the request built from an accepted revision, and how what the book
 * did with it becomes an attempt's outcome. Pure: no I/O.
 *
 * An attempt is ACCEPTED only when the book named an invoice AND CRM read that
 * invoice back with the intent's currency and gross. A refusal the book stated
 * plainly (a 4xx that says the request was wrong or not allowed) is REFUSED; a
 * request that never left is NOT_SENT. Everything else is UNKNOWN: a deadline,
 * a server error, a conflict, a rate limit, an answer in text, an answer with
 * no invoice id, an invoice that could not be read back or that reads back
 * with other amounts. An UNKNOWN attempt is never retried: finance reconciles
 * it against the book. No outcome is inferred from a status code alone where
 * the book could have created the invoice.
 */
import { formatMinorAsDecimal } from '../money';
import type { AccountingInvoiceClosing, AccountingInvoiceDraft, AccountingIssueAnswer, AccountingResult } from './contract';
import { CRM_INVOICE_DISPATCH_GRACE_MS } from './issue-policy';

/** The contract an attempt's request is written under; a later shape is a new version. */
export const CRM_INVOICE_ISSUE_CONTRACT = 'crm-invoice-issue/1';

export const CRM_INVOICE_ATTEMPT_STATES = [
    'DISPATCHING',
    'ACCEPTED',
    'REFUSED',
    'NOT_SENT',
    'UNKNOWN',
    'RESOLVED_LINKED',
    'RESOLVED_NOT_ISSUED',
] as const;
export type CrmInvoiceAttemptStateValue = (typeof CRM_INVOICE_ATTEMPT_STATES)[number];

/**
 * Why an attempt settled REFUSED, NOT_SENT or UNKNOWN. A CHECK holds the shape
 * (upper case and underscores). RECOVERED_FROM_BOOK is the one an ACCEPTED
 * attempt carries: a restore lost it, and finance recorded it again from the
 * invoice the book holds under its tag.
 */
export const CRM_INVOICE_ATTEMPT_OUTCOMES = [
    'NOT_REACHABLE',
    'INVALID_REQUEST',
    'REFUSED',
    'NOT_FOUND',
    'TIMEOUT',
    'CONFLICT',
    'RATE_LIMITED',
    'UNAVAILABLE',
    'UNEXPECTED_STATUS',
    'TOO_LARGE',
    'ANSWERED_IN_TEXT',
    'NO_INVOICE_ID',
    'UNVERIFIED',
    'AMOUNT_MISMATCH',
    'NO_ANSWER',
    'INVOICE_ALREADY_LINKED',
    'RECOVERED_FROM_BOOK',
] as const;
export type CrmInvoiceAttemptOutcome = (typeof CRM_INVOICE_ATTEMPT_OUTCOMES)[number];

/** What the tag of every attempt starts with, in the book's records. */
export const CRM_INVOICE_ATTEMPT_TAG_PREFIX = 'inflect:';
/** A tag as an attempt stores it (the CHECK `CrmInvoiceAttempt_shape`). */
export const CRM_INVOICE_ATTEMPT_TAG = /^inflect:[a-z0-9]{8,40}$/;

/** How a reconciliation linked an unknown attempt: the book's invoice carries the attempt's tag, or finance matched it. */
export const CRM_INVOICE_RESOLVE_LINK_REASONS = ['TAGGED_IN_BOOK', 'MATCHED_IN_BOOK'] as const;
/** Why a reconciliation found no invoice: the book showed none, or another reason finance writes down. */
export const CRM_INVOICE_RESOLVE_NOT_ISSUED_REASONS = ['NOT_IN_BOOK', 'OTHER'] as const;
export type CrmInvoiceResolveNotIssuedReason = (typeof CRM_INVOICE_RESOLVE_NOT_ISSUED_REASONS)[number];

/** The most characters of a line's description sent to the book. */
export const CRM_INVOICE_LINE_DESCRIPTION_MAX = 500;

/** A revision line, as the request needs it. */
export interface IssueLine {
    lineLabel: string;
    unitLabel: string;
    quantity: string;
    netMinor: number;
}

/**
 * The request for an accepted revision: one item per line at quantity 1 for
 * the line's rounded net (so the book's net is the revision's to the cent,
 * whatever rounding it would apply to a quantity times a price), the line's
 * quantity and unit kept in its description, and the revision's VAT.
 */
export function issueDraft(input: {
    customerExternalId: string;
    currency: string;
    taxMinor: number;
    invoicedOn: string;
    attemptReference: string;
    lines: readonly IssueLine[];
}): AccountingInvoiceDraft {
    return {
        customerExternalId: input.customerExternalId,
        currency: input.currency,
        invoicedOn: input.invoicedOn,
        paymentMethod: 'bank_transfer',
        priceType: 'net',
        vatAmount: formatMinorAsDecimal(input.taxMinor, input.currency),
        items: input.lines.map((line) => ({
            quantity: '1',
            price: formatMinorAsDecimal(line.netMinor, input.currency),
            description: `${line.lineLabel} (${line.quantity} ${line.unitLabel})`.slice(0, CRM_INVOICE_LINE_DESCRIPTION_MAX),
        })),
        tags: [input.attemptReference],
    };
}

/** What the book's answer settles, before any read-back. `CLAIMED`: it named an invoice, to be read back. */
export type IssueClassification =
    | { state: 'CLAIMED'; answerStatus: number; invoiceId: string; invoiceNumber: string | null }
    | {
          state: 'REFUSED' | 'NOT_SENT' | 'UNKNOWN';
          outcomeCode: CrmInvoiceAttemptOutcome;
          answerStatus: number | null;
          invoiceId: string | null;
          invoiceNumber: string | null;
      };

const REFUSAL_STATUS: Readonly<Record<number, CrmInvoiceAttemptOutcome>> = {
    400: 'INVALID_REQUEST',
    401: 'REFUSED',
    403: 'REFUSED',
    404: 'NOT_FOUND',
    422: 'INVALID_REQUEST',
};

export function classifyIssueAnswer(answer: AccountingIssueAnswer): IssueClassification {
    if (answer.kind === 'NOT_SENT') {
        return { state: 'NOT_SENT', outcomeCode: 'NOT_REACHABLE', answerStatus: null, invoiceId: null, invoiceNumber: null };
    }
    if (answer.kind === 'NO_ANSWER') {
        return { state: 'UNKNOWN', outcomeCode: 'TIMEOUT', answerStatus: null, invoiceId: null, invoiceNumber: null };
    }
    const { status } = answer;
    const unknown = (outcomeCode: CrmInvoiceAttemptOutcome): IssueClassification => ({
        state: 'UNKNOWN',
        outcomeCode,
        answerStatus: status,
        invoiceId: answer.invoiceId,
        invoiceNumber: answer.invoiceNumber,
    });
    if (status >= 200 && status <= 299) {
        if (answer.body === 'TOO_LARGE') return unknown('TOO_LARGE');
        if (answer.body === 'TEXT') return unknown('ANSWERED_IN_TEXT');
        if (!answer.invoiceId) return unknown('NO_INVOICE_ID');
        return { state: 'CLAIMED', answerStatus: status, invoiceId: answer.invoiceId, invoiceNumber: answer.invoiceNumber };
    }
    const refusal = REFUSAL_STATUS[status];
    if (refusal) return { state: 'REFUSED', outcomeCode: refusal, answerStatus: status, invoiceId: null, invoiceNumber: null };
    if (status === 409) return unknown('CONFLICT');
    if (status === 429) return unknown('RATE_LIMITED');
    if (status >= 500 && status <= 599) return unknown('UNAVAILABLE');
    return unknown('UNEXPECTED_STATUS');
}

/**
 * Whether the invoice the book named reads back as the intent's: the same
 * id, currency and gross. A read that failed leaves it UNVERIFIED; other
 * amounts are AMOUNT_MISMATCH. Both are UNKNOWN for finance to reconcile.
 */
export function confirmReadBack(
    intent: { currency: string; grossMinor: number },
    readBack: AccountingResult<AccountingInvoiceClosing>,
): { confirmed: true } | { confirmed: false; outcomeCode: 'UNVERIFIED' | 'AMOUNT_MISMATCH' } {
    if (!readBack.ok) return { confirmed: false, outcomeCode: 'UNVERIFIED' };
    if (readBack.value.currency !== intent.currency || readBack.value.amountMinor !== intent.grossMinor) {
        return { confirmed: false, outcomeCode: 'AMOUNT_MISMATCH' };
    }
    return { confirmed: true };
}

/** An attempt as read now: one still being sent after the grace period reads as UNKNOWN. */
export function effectiveAttemptState(
    attempt: { state: CrmInvoiceAttemptStateValue; dispatchedAt: Date },
    now: Date,
    graceMs: number = CRM_INVOICE_DISPATCH_GRACE_MS,
): CrmInvoiceAttemptStateValue {
    if (attempt.state === 'DISPATCHING' && now.getTime() - attempt.dispatchedAt.getTime() >= graceMs) return 'UNKNOWN';
    return attempt.state;
}

/** The attempt's tag in the book, from 24 random hex characters. */
export function attemptReferenceOf(randomHex: string): string {
    return `inflect:${randomHex}`;
}
