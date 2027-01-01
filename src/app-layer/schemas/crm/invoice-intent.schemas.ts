/**
 * Request shapes of CRM's finance queue (Inflect Business P06.3b) and its
 * handoff to external books (P07.1). Every body is strict: a member the route
 * does not take is a 400, never ignored, so a body cannot name an amount, a
 * digest, a status, an issuer route or a workspace. An offer names revisions
 * only, and a handoff names intents only; the server copies their figures.
 */
import { z } from 'zod';
import type { CrmInvoiceIntentStatus } from '@prisma/client';
import { CRM_INVOICE_BALANCE_CORRECTIONS, CRM_INVOICE_FACT_KINDS } from '@/lib/crm/invoice-status';
import { CRM_ERP_NOTICE_SETTLE_CODES } from '@/lib/crm/invoice-erp-notice';

const id = z.string().min(1).max(64);
const commandKey = z.string().max(200);

/** Spelled out so a request never depends on which build of the client runs; a unit test holds them to the enum and the CHECK. */
export const CRM_INVOICE_INTENT_STATUS_VALUES = ['QUEUED', 'HELD', 'HANDED_OFF', 'ISSUING', 'LINKED', 'IN_REVIEW'] as const satisfies readonly CrmInvoiceIntentStatus[];
export const CRM_INVOICE_INTENT_HOLD_REASON_VALUES = ['PRICE_ERROR', 'TAX_ERROR', 'BUYER_DETAILS', 'DUPLICATE', 'CUSTOMER_CHANGE', 'OTHER'] as const;

/**
 * Offer 1 to 20 accepted revisions, or (P10.1) confirmed sales orders, to
 * finance; the PDF language stored with them if none is yet.
 */
export const CrmInvoiceIntentOfferBody = z
    .object({
        revisionIds: z.array(id).max(20).optional(),
        /** P10.1: confirmed sales orders, each offering its revision. */
        orderIds: z.array(id).max(20).optional(),
        documentLocale: z.enum(['bg', 'en']).optional(),
        /** P07.1: an optional order reference per revision or order named above (one line, up to 100 characters). */
        orderReferences: z.record(id, z.string().max(400)).optional(),
    })
    .strict()
    .refine((b) => (b.revisionIds?.length ?? 0) + (b.orderIds?.length ?? 0) >= 1, {
        message: 'Name 1 to 20 revisions or orders.',
        path: ['revisionIds'],
    });

/** The finance queue's filters and page. */
export const CrmInvoiceIntentListQuery = z
    .object({
        status: z.enum(CRM_INVOICE_INTENT_STATUS_VALUES).optional(),
        currency: z.string().max(3).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: z.string().max(100).optional(),
    })
    .strip();

/** Hold a queued entry for review, with a closed reason (`OTHER` needs a note). */
export const CrmInvoiceIntentHoldBody = z
    .object({
        reasonCode: z.enum(CRM_INVOICE_INTENT_HOLD_REASON_VALUES),
        note: z.string().max(4000).optional(),
        expectedVersion: z.number().int().min(1),
        /** Or the `Idempotency-Key` header. */
        commandId: commandKey.optional(),
    })
    .strict();

/** Release a held entry back to the queue (finance only). */
export const CrmInvoiceIntentReleaseBody = z
    .object({
        note: z.string().max(4000).optional(),
        expectedVersion: z.number().int().min(1),
        /** Or the `Idempotency-Key` header. */
        commandId: commandKey.optional(),
    })
    .strict();

/** P07.1: the review decisions and their reasons, spelled out as the usecase and the CHECK hold them. */
export const CRM_INVOICE_REVIEW_DECISION_VALUES = ['CONFIRM', 'DISMISS'] as const;
export const CRM_INVOICE_REVIEW_REASON_VALUES = ['PRIOR_REFERENCE_WRONG', 'DISTINCT_INVOICES', 'ERP_INVOICE_STANDS', 'ENTERED_IN_ERROR', 'DUPLICATE', 'OTHER'] as const;

/** Plan, or make, a handoff of 1 to 100 finance queue entries, in this order. */
export const CrmInvoiceHandoffPreviewBody = z
    .object({
        intentIds: z.array(id).min(1).max(100),
    })
    .strict();

export const CrmInvoiceHandoffCommitBody = z
    .object({
        intentIds: z.array(id).min(1).max(100),
        /** Or the `Idempotency-Key` header. */
        commandId: commandKey.optional(),
        /** The `contentHash` of the preview being confirmed: a plan that differs is refused. */
        expectedContentHash: z.string().regex(/^[0-9a-f]{64}$/),
    })
    .strict();

/** The handoff list's page. */
export const CrmInvoiceHandoffListQuery = z
    .object({
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: z.string().max(100).optional(),
    })
    .strip();

/** Attach the external invoice finance confirmed: who issued it, its number there and the time its record carries. */
export const CrmInvoiceReferenceBody = z
    .object({
        externalIssuer: z.string().max(400),
        externalReference: z.string().max(400),
        sourceTimestamp: z.string().max(40),
        note: z.string().max(4000).optional(),
        expectedVersion: z.number().int().min(1),
        /** Or the `Idempotency-Key` header. */
        commandId: commandKey.optional(),
    })
    .strict();

/** Confirm or dismiss the reference an entry in review waits on (`OTHER` needs a note). */
export const CrmInvoiceReviewBody = z
    .object({
        linkId: id,
        decision: z.enum(CRM_INVOICE_REVIEW_DECISION_VALUES),
        reasonCode: z.enum(CRM_INVOICE_REVIEW_REASON_VALUES),
        note: z.string().max(4000).optional(),
        expectedVersion: z.number().int().min(1),
        /** Or the `Idempotency-Key` header. */
        commandId: commandKey.optional(),
    })
    .strict();

/** Settle an ERP invoice the entry could not take (`OTHER` needs a note). */
export const CrmInvoiceErpSettleBody = z
    .object({
        noticeId: id,
        settleCode: z.enum(CRM_ERP_NOTICE_SETTLE_CODES),
        note: z.string().max(4000).optional(),
        expectedVersion: z.number().int().min(1),
        /** Or the `Idempotency-Key` header. */
        commandId: commandKey.optional(),
    })
    .strict();

/** Spelled out like the statuses above; a unit test holds them to the usecase's own lists. */
export const CRM_INVOICE_RECONCILE_RESOLUTION_VALUES = ['LINK', 'NOT_ISSUED'] as const;
export const CRM_INVOICE_RECONCILE_REASON_VALUES = ['NOT_IN_BOOK', 'OTHER'] as const;

/**
 * Issue the entry through one accounting connection (P07.3). The body names
 * the connection and nothing it would send: the server builds the invoice
 * from the entry, the customer link and the item links.
 */
export const CrmInvoiceIssueBody = z
    .object({
        connectionId: id,
        expectedVersion: z.number().int().min(1),
        /** Or the `Idempotency-Key` header. */
        commandId: commandKey.optional(),
    })
    .strict();

/**
 * Settle an attempt whose outcome is unknown, from the book (P07.3): `LINK`
 * names the invoice id the book holds and the time its record carries;
 * `NOT_ISSUED` gives a reason (`OTHER` needs a note) and names no invoice.
 */
export const CrmInvoiceReconcileBody = z
    .object({
        attemptId: id,
        /** The attempt's version as read. */
        expectedVersion: z.number().int().min(1),
        resolution: z.enum(CRM_INVOICE_RECONCILE_RESOLUTION_VALUES),
        externalReference: z.string().max(64).optional(),
        sourceTimestamp: z.string().max(40).optional(),
        reasonCode: z.enum(CRM_INVOICE_RECONCILE_REASON_VALUES).optional(),
        note: z.string().max(4000).optional(),
        /** Or the `Idempotency-Key` header. */
        commandId: commandKey.optional(),
    })
    .strict();

/**
 * Record again, after a database restore, the issue attempt whose invoice the
 * book still holds: the connection, the invoice (its id in the book or its
 * tag, one of the two) and the entry it belongs to. The figures are read from
 * the book, never taken from the body.
 */
export const CrmInvoiceRecoveryBody = z
    .object({
        connectionId: id,
        intentId: id,
        expectedVersion: z.number().int().min(1),
        externalReference: z.string().max(64).optional(),
        attemptReference: z.string().max(64).optional(),
        /** Or the `Idempotency-Key` header. */
        commandId: commandKey.optional(),
    })
    .strict();

/** Read the invoice's balance from the book that issued it (P07.3b). */
export const CrmInvoiceBalanceRefreshBody = z
    .object({
        /** Or the `Idempotency-Key` header. */
        commandId: commandKey.optional(),
    })
    .strict();

/**
 * Record what finance's own books show is unpaid (P07.3b), as decimal text in
 * the entry's currency, with the time those books show it at; or correct an
 * earlier check, naming it and why (`ENTERED_IN_ERROR` withdraws it and states
 * no figures; `OTHER` needs a note).
 */
export const CrmInvoiceBalanceCheckBody = z
    .object({
        unpaid: z.string().max(40).optional(),
        sourceTimestamp: z.string().max(40).optional(),
        correctsObservationId: id.optional(),
        correctionCode: z.enum(CRM_INVOICE_BALANCE_CORRECTIONS).optional(),
        note: z.string().max(4000).optional(),
        /** Or the `Idempotency-Key` header. */
        commandId: commandKey.optional(),
    })
    .strict();

/**
 * Record that the invoice was delivered, voided, disputed or that a dispute
 * ended, with when and a code from the kind's list (`OTHER` needs a note); or
 * retract a fact recorded in error, naming it (P07.3b).
 */
export const CrmInvoiceFactBody = z
    .object({
        kind: z.enum(CRM_INVOICE_FACT_KINDS),
        code: z.string().min(1).max(40),
        occurredAt: z.string().max(40).optional(),
        /** A void's credit note number. */
        externalReference: z.string().max(400).optional(),
        retractsFactId: id.optional(),
        note: z.string().max(4000).optional(),
        /** Or the `Idempotency-Key` header. */
        commandId: commandKey.optional(),
    })
    .strict();
