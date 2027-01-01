/**
 * CRM's finance queue (Inflect Business P06.3b): an accepted quote revision
 * is offered to finance as an INVOICE INTENT, the one entry per workspace and
 * accepted revision that a later direct handoff, or one through an order,
 * shares. Nothing here issues an invoice, sends a message or calls a book.
 *
 * Offering (`offerCrmInvoiceIntents`) takes up to 20 revision ids and answers
 * one row per id: the intent CREATED, the intent that already EXISTS (a
 * second offer, by anybody, returns the first), or the reason it is
 * EXCLUDED. Only an ACCEPTED revision whose stored content still checks out
 * is eligible (an accepted revision is final: its quote takes no newer
 * revision), at a team account (a private account's finance would not see
 * it), on a deal that was not lost, offered by somebody who may work the
 * deal. A revision the caller cannot see is `NOT_FOUND`, never named. The
 * offer stores the offer PDF in the language asked for (`bg` by default) if
 * it is not stored yet, and the intent names every stored document of the
 * revision with its SHA-256, so the figures finance reads, the PDF and the
 * accepted revision can be reconciled. The database checks every copied
 * value against the revision (trigger `crm_invoice_intent_guard`).
 *
 * The queue (`listCrmInvoiceIntents`) and every intent in it are read by a
 * finance reviewer: a person holding `crm.finance_review` (never a key).
 * Finance keeps seeing an intent if its account is made private after the
 * offer: the owner handed it over. Anybody else reads an intent only where
 * they see its deal.
 *
 * A seller who may work the deal, or finance, HOLDS a queued intent for
 * review with a closed reason (an error in the accepted offer is routed to
 * finance this way, never fixed by editing the revision); only finance
 * RELEASES it back to the queue, and not while an invoice ERP issued for it is
 * unsettled (`invoice-erp-notices.ts`). Both name the version they read (409
 * `CRM_STALE_VERSION` with the latest) and a workspace-unique command id
 * (the same command again answers `replayed`).
 *
 * P07.3a: finance may instead ISSUE a queued intent through an accounting
 * connection (`invoice-issue.ts`). The first attempt fixes the issuer to that
 * connection (ISSUING), so neither a handoff nor a manually recorded
 * reference can reach it afterwards; its attempts are read here with the
 * intent.
 */
import { createHash } from 'node:crypto';
import type { CrmInvoiceIntentStatus, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, ForbiddenError, notFound } from '@/lib/errors/types';
import { canonicalJson } from '@/lib/canonical-json';
import type { QuoteDocumentLocale } from '@/lib/crm/quote-document/format';
import {
    assertCrm,
    assertCrmFinanceReviewer,
    assertMayWorkDeal,
    isCrmFinanceReviewer,
    isRecordId,
    mayWorkDeal,
    visibleDealWhere,
} from './policy';
import { CRM_COMMAND_KEY, readVisibleDeal } from './deals';
import { revisionWithQuoteSelect, viewOf, type RevisionWithQuote } from './quote-decisions';
import { ensureStoredQuoteDocument, parseQuoteDocumentLocale } from './quote-documents';
import { buyerOf, quoteReference, type CrmQuoteRevisionView, type QuoteIntegrity } from './quote-views';
import { quoteText, utcToday } from './quote-values';
import { singleLineText } from '@/lib/crm/invoice-reference';
import { effectiveAttemptState, type CrmInvoiceAttemptStateValue } from '@/lib/crm/accounting/issue';
import { CRM_ACCOUNTING_WRITES_ACTIVE, CRM_INVOICE_DISPATCH_GRACE_MS } from '@/lib/crm/accounting/issue-policy';
import { CRM_ORDER_CREATION_ACTIVE } from '@/lib/crm/order-brake';
import type { CrmInvoicePaymentState } from '@/lib/crm/invoice-status';
import { invoiceStatusInTx, type CrmInvoiceStatusView } from './invoice-status-view';
import { readOpenModuleDispatchHold } from '@/app-layer/automation/module-dispatch-hold';
import {
    assertNoOpenErpInvoice,
    CRM_INVOICE_ERP_NOTICES_SHOWN,
    erpNoticeFacts,
    erpNoticeSelect,
    toErpNoticeView,
    type CrmInvoiceErpNoticeView,
} from './invoice-erp-notice-view';
import {
    ORDER_EXCLUSION_MESSAGE,
    orderExclusionInTx,
    orderExclusionOfDbError,
    readLiveOrderInTx,
    readOrderPolicyInTx,
    salesOrderReference,
    type CrmOrderExclusion,
} from './order-policy';

/** The handoff contract an intent is written under; a later shape is a new version. */
export const CRM_INVOICE_INTENT_CONTRACT = 'crm-invoice-intent/1';
export const CRM_INVOICE_INTENT_BATCH_MAX = 20;
export const CRM_INVOICE_INTENT_NOTE_MAX = 2000;
export const CRM_INVOICE_INTENT_PAGE_MAX = 100;
/** How many recorded references an intent's detail lists (P07.1). */
export const CRM_INVOICE_LINKS_SHOWN = 50;
/**
 * The statuses finance records an external invoice reference from (P07.1):
 * a handed-off intent and a linked one (the same reference again changes
 * nothing; another goes to review). A queued intent is handed off first, so
 * the handoff fixes its issuer before any invoice is named; not a held one
 * (release it first) and not one in review (decide that first).
 */
export const CRM_INVOICE_REFERENCE_FROM: readonly CrmInvoiceIntentStatus[] = ['HANDED_OFF', 'LINKED'];
/** Why an intent is held for review. A CHECK holds the same list; a new code widens it in a migration. */
export const CRM_INVOICE_INTENT_HOLD_REASONS = ['PRICE_ERROR', 'TAX_ERROR', 'BUYER_DETAILS', 'DUPLICATE', 'CUSTOMER_CHANGE', 'OTHER'] as const;
export type CrmInvoiceIntentHoldReason = (typeof CRM_INVOICE_INTENT_HOLD_REASONS)[number];
/** The hold CRM records itself when ERP issued the invoice with other figures (`invoice-issued.ts`); nobody chooses it. */
export const CRM_INVOICE_ERP_HOLD_REASON = 'ERP_FIGURES_DIFFER';
export type CrmInvoiceIntentRecordedHoldReason = CrmInvoiceIntentHoldReason | typeof CRM_INVOICE_ERP_HOLD_REASON;
export const CRM_INVOICE_INTENT_STATUSES = ['QUEUED', 'HELD', 'HANDED_OFF', 'ISSUING', 'LINKED', 'IN_REVIEW'] as const satisfies readonly CrmInvoiceIntentStatus[];
/** An order reference given with an offer (P07.1): up to 100 printable characters. */
export const CRM_INVOICE_INTENT_ORDER_REFERENCE_MAX = 100;
/**
 * The route an intent is issued through once finance takes it: MANUAL by a
 * handoff (P07.1), CONNECTION by a first issue attempt through an accounting
 * connection (P07.3a), ERP when ERP answered the request with the invoice it
 * issued (`invoice-issued.ts`). Fixed once set.
 */
export const CRM_INVOICE_ISSUERS = ['MANUAL', 'CONNECTION', 'ERP'] as const;
/** How many issue attempts an intent's detail lists (P07.3a). */
export const CRM_INVOICE_ATTEMPTS_SHOWN = 50;
export type CrmInvoiceIssuer = (typeof CRM_INVOICE_ISSUERS)[number];

/**
 * Why a revision is not offered to finance. P10.1 adds the order path's
 * three (`order-policy.ts`): the workspace requires a confirmed order, the
 * revision's order is a draft, or its only order was cancelled.
 */
export type CrmInvoiceIntentExclusion =
    | 'NOT_FOUND'
    | 'NOT_ACCEPTED'
    | 'INTEGRITY'
    | 'ACCOUNT_PRIVATE'
    | 'DEAL_LOST'
    | 'NOT_YOURS'
    | CrmOrderExclusion;

const EXCLUSION_MESSAGE: Record<CrmInvoiceIntentExclusion, string> = {
    NOT_FOUND: 'Quote revision not found.',
    NOT_ACCEPTED: 'Only a revision the customer accepted is handed to finance.',
    INTEGRITY: 'The revision’s stored content does not check out; it cannot be handed to finance.',
    ACCOUNT_PRIVATE: 'The account is private: make it a team account so finance can see it.',
    DEAL_LOST: 'The deal was lost; its quote is not handed to finance.',
    NOT_YOURS: 'Only the deal’s owner or a sales manager hands its quote to finance.',
    ...ORDER_EXCLUSION_MESSAGE,
};

export interface CrmInvoiceIntentDocument {
    documentId: string;
    locale: 'BG' | 'EN';
    sha256: string;
}

export interface CrmInvoiceIntentView {
    id: string;
    quoteId: string;
    revisionId: string;
    dealId: string;
    accountId: string;
    contractVersion: string;
    /** `Q-0001`. */
    quoteReference: string;
    /** The buyer's name as the accepted revision froze it (P06.3d): whom finance invoices. */
    buyerName: string;
    quoteNumber: number;
    revisionNumber: number;
    currency: string;
    netMinor: number;
    taxMinor: number;
    grossMinor: number;
    contentHash: string;
    acceptanceDecisionId: string;
    documents: CrmInvoiceIntentDocument[];
    status: CrmInvoiceIntentStatus;
    holdReasonCode: CrmInvoiceIntentRecordedHoldReason | null;
    /** The order reference given with the offer (P07.1), or null. */
    orderReference: string | null;
    /** The route it is issued through, fixed once finance takes it (P07.1), or null while queued or held. */
    issuer: CrmInvoiceIssuer | null;
    /** The accounting connection it is issued through (P07.3a): set exactly when the issuer is CONNECTION. */
    issuerConnectionId: string | null;
    issuerLockedAt: Date | null;
    version: number;
    offeredByUserId: string;
    offeredAt: Date;
    updatedAt: Date;
}

export type CrmInvoiceIntentEventKind =
    | 'OFFERED'
    | 'HELD'
    | 'RELEASED'
    | 'HANDED_OFF'
    | 'ISSUE_STARTED'
    | 'LINKED'
    | 'REVIEW_OPENED'
    | 'REVIEW_RESOLVED';

export interface CrmInvoiceIntentEventView {
    id: string;
    kind: CrmInvoiceIntentEventKind;
    fromStatus: CrmInvoiceIntentStatus | null;
    toStatus: CrmInvoiceIntentStatus;
    toVersion: number;
    /** A hold's code, a review's (why it opened) or its decision's (why it closed). */
    reasonCode: string | null;
    /** The handoff that took it (HANDED_OFF). */
    batchId: string | null;
    /** The external reference the step recorded or decided. */
    linkId: string | null;
    /** The issue attempt the step started or linked (P07.3a). */
    attemptId: string | null;
    note: string | null;
    actorUserId: string;
    createdAt: Date;
}

export type CrmInvoiceLinkStateValue = 'EFFECTIVE' | 'IN_REVIEW' | 'DISMISSED' | 'SUPERSEDED';

/** An invoice the intent became in an external book, as finance recorded it (P07.1). */
export interface CrmInvoiceLinkView {
    id: string;
    intentId: string;
    /** MANUAL: finance typed it (P07.1). PROVIDER: an issue attempt made it (P07.3a). ERP: ERP told CRM it issued it. */
    linkSource: 'MANUAL' | 'PROVIDER' | 'ERP';
    /** The accounting connection, attempt and book's invoice id of a PROVIDER link. */
    connectionId: string | null;
    attemptId: string | null;
    providerInvoiceId: string | null;
    externalIssuer: string;
    externalReference: string;
    sourceTimestamp: Date;
    state: CrmInvoiceLinkStateValue;
    reviewReasonCode: 'REFERENCE_DIFFERS' | 'REFERENCE_ON_ANOTHER_INTENT' | 'ISSUED_BY_ERP' | null;
    conflictingIntentId: string | null;
    note: string | null;
    recordedByUserId: string;
    recordedAt: Date;
    settledByUserId: string | null;
    settledAt: Date | null;
    settleReasonCode: string | null;
    supersededByLinkId: string | null;
}

/** One attempt to issue the intent through an accounting connection (P07.3a). */
export interface CrmInvoiceAttemptView {
    id: string;
    intentId: string;
    connectionId: string;
    attemptNumber: number;
    contractVersion: string;
    requestHash: string;
    /** The tag sent with the request (`inflect:<id>`), searched for in the book. */
    attemptReference: string;
    /** As stored. */
    state: CrmInvoiceAttemptStateValue;
    /** As read now: one still being sent after the grace period reads UNKNOWN. */
    effectiveState: CrmInvoiceAttemptStateValue;
    outcomeCode: string | null;
    answerStatus: number | null;
    providerInvoiceId: string | null;
    providerInvoiceNumber: string | null;
    linkId: string | null;
    dispatchedAt: Date;
    answeredAt: Date | null;
    startedByUserId: string;
    version: number;
    resolvedByUserId: string | null;
    resolvedAt: Date | null;
    resolutionReasonCode: string | null;
    note: string | null;
    bookCheckedAt: Date | null;
    /** When a restore lost the attempt and finance recorded it again from the book, and CRM read the invoice there; else null. */
    recoveredFromBookAt: Date | null;
}

/** The handoff that took an intent (P07.1). */
export interface CrmInvoiceIntentHandoffRef {
    batchId: string;
    /** `H-0001`. */
    batchReference: string;
    createdAt: Date;
}

export type CrmInvoiceIntentDocumentState = 'MATCH' | 'MISSING' | 'ALTERED';

/** How the intent, the accepted revision and the stored PDFs agree, read now. */
export interface CrmInvoiceIntentReconciliation {
    state: 'RECONCILED' | 'NEEDS_REVIEW';
    /** The revision's stored content re-priced and re-hashed now. */
    revisionIntegrity: QuoteIntegrity;
    /** The intent's currency, amounts and hash are the revision's. */
    matchesRevision: boolean;
    documents: Array<CrmInvoiceIntentDocument & { state: CrmInvoiceIntentDocumentState }>;
}

export interface CrmInvoiceIntentDetail {
    intent: CrmInvoiceIntentView;
    events: CrmInvoiceIntentEventView[];
    reconciliation: CrmInvoiceIntentReconciliation;
    /** The accepted revision in full: lines, buyer, seller and tax breakdown as offered. */
    revision: CrmQuoteRevisionView;
    /** How and when the customer accepted, and their reference (an order number or similar). */
    acceptance: { method: string; customerAcceptedAt: Date; reference: string | null } | null;
    /** The handoff that took it (P07.1), or null. */
    handoff: CrmInvoiceIntentHandoffRef | null;
    /** The external invoice references finance recorded, newest first (P07.1). */
    links: CrmInvoiceLinkView[];
    /** The attempts to issue it through an accounting connection, newest first (P07.3a). */
    attempts: CrmInvoiceAttemptView[];
    /**
     * The invoices ERP issued for it while it could not take them, unsettled
     * first, newest first. While one is unsettled nothing else issues an invoice
     * for it. Amounts are finance's alone, as an issued invoice's are.
     */
    erpInvoices: CrmInvoiceErpNoticeView[];
    /** The ERP invoice waiting in review was voided in ERP: it can only be dismissed. */
    reviewVoidedInErp: boolean;
    /**
     * Its invoice's standing (P07.3b): issued, delivered, what is unpaid and as
     * of when, void and disputed, each its own fact. The history behind them
     * is finance's alone (`history` is null for anybody else).
     */
    status: CrmInvoiceStatusView;
    /**
     * P10.1: the revision's sales order that is not cancelled, if any. Its
     * status is its own (confirmed, fulfilled) and moves apart from the
     * intent's.
     */
    order: { id: string; orderReference: string; status: string; confirmedAt: Date | null } | null;
    /**
     * What the caller may do with it now. `openQuote` (P06.3d): the caller
     * sees the deal, so the quote page and its PDFs open for them; finance
     * reads an intent whose account was made private since, but not its deal.
     */
    can: {
        hold: boolean;
        release: boolean;
        openQuote: boolean;
        /** Finance may record the invoice it became (P07.1). */
        recordReference: boolean;
        /** Finance may decide the reference in review (P07.1). */
        decideReview: boolean;
        /** Finance may start an issue attempt through a connection now (P07.3a). */
        issue: boolean;
        /** Finance may reconcile the attempt whose outcome is unknown (P07.3a). */
        reconcile: boolean;
        /** Finance may settle an invoice ERP issued for it that it could not take. */
        settleErpInvoice: boolean;
        /** Finance may read the invoice's balance from its book (P07.3b: a LINKED intent whose invoice a connection issued). */
        refreshBalance: boolean;
        /** Finance may record a balance check from its own books (P07.3b). */
        recordBalance: boolean;
        /** Finance may record a delivery, void or dispute fact (P07.3b). */
        recordFact: boolean;
    };
}

/**
 * One row of an offer. `orderId` is the sales order the row was named by
 * (P10.1), or null for a revision named directly; `revisionId` is null only
 * for an order the caller cannot see.
 */
export type CrmInvoiceIntentOutcome =
    | {
        revisionId: string;
        orderId: string | null;
        outcome: 'CREATED' | 'EXISTING';
        intent: CrmInvoiceIntentView;
        exclusion: null;
        /**
         * P07.1: the offer named an order reference other than the one the
         * existing intent was offered with. The intent keeps its own: its
         * terms are frozen.
         */
        orderReferenceDiffers: boolean;
    }
    | {
        revisionId: string | null;
        orderId: string | null;
        outcome: 'EXCLUDED';
        intent: null;
        exclusion: { code: CrmInvoiceIntentExclusion; message: string };
    };

export interface OfferCrmInvoiceIntentsInput {
    /** Accepted revisions offered directly. With `orderIds`, 1 to 20 in all. */
    revisionIds?: string[] | null;
    /**
     * P10.1: confirmed sales orders, each offering its revision. The intent's
     * order reference is the one given for the order, else the customer's
     * own reference on the order, else the order's number (`SO-0001`).
     */
    orderIds?: string[] | null;
    /** The language of the PDF stored with the offer if none is stored yet (`bg` by default). */
    documentLocale?: string | null;
    /** P07.1: an order reference per revision id or (P10.1) order id named above. */
    orderReferences?: Record<string, string> | null;
}

export interface CrmInvoiceIntentListInput {
    status?: string | null;
    currency?: string | null;
    cursor?: string | null;
    limit?: number | null;
}

export interface CrmInvoiceIntentPage {
    items: CrmInvoiceIntentView[];
    nextCursor: string | null;
}

export interface HoldCrmInvoiceIntentInput {
    reasonCode: string;
    note?: string | null;
    expectedVersion: number;
    commandId: string;
}

export interface ReleaseCrmInvoiceIntentInput {
    note?: string | null;
    expectedVersion: number;
    commandId: string;
}

export interface CrmInvoiceIntentCommandResult {
    intent: CrmInvoiceIntentView;
    event: CrmInvoiceIntentEventView;
    replayed: boolean;
}

/**
 * The issued invoice of a quote as its page shows it, to finance as to
 * anybody else: paid, partly paid or unpaid and as of when, and whether it was
 * voided, never an amount.
 */
export interface CrmQuoteInvoiceView {
    payment: CrmInvoicePaymentState;
    /** The time the reading states, and whether that is more than a day ago. */
    asOf: Date | null;
    stale: boolean;
    voided: boolean;
}

/** What the quote page shows of its accepted revision's place in the finance queue. */
export interface CrmQuoteFinanceView {
    intent: Pick<CrmInvoiceIntentView, 'id' | 'revisionId' | 'status' | 'holdReasonCode' | 'version' | 'offeredAt' | 'grossMinor' | 'currency'> | null;
    /** Null until finance holds an issued invoice for it. */
    invoice: CrmQuoteInvoiceView | null;
    /** Whether the caller may offer the current revision now, and if not, why. */
    offer: { allowed: boolean; refusal: CrmInvoiceIntentExclusion | 'ALREADY_OFFERED' | null };
    /** P10.1: the workspace's order policy, and the current revision's order that is not cancelled, if any. */
    orderPolicy: 'DIRECT' | 'ORDER_REQUIRED';
    order: { id: string; orderNumber: number; orderReference: string; status: string; version: number } | null;
    /**
     * P10.1b: whether the caller may open a sales order for the current
     * revision now, decided as `createCrmSalesOrder` decides it (an order
     * already open, a revision that is not accepted or verified, a private
     * account, a lost deal, a deal the caller may not work, or the brake).
     */
    orderOpen: { allowed: boolean; refusal: CrmQuoteOrderOpenRefusal | null };
}

export type CrmQuoteOrderOpenRefusal =
    | 'ORDER_EXISTS'
    | 'NOT_ACCEPTED'
    | 'INTEGRITY'
    | 'ACCOUNT_PRIVATE'
    | 'DEAL_LOST'
    | 'NOT_YOURS'
    | 'PAUSED';

// ─── Rows ───────────────────────────────────────────────────────────────────

export const intentSelect = {
    id: true,
    quoteId: true,
    revisionId: true,
    dealId: true,
    accountId: true,
    contractVersion: true,
    quoteNumber: true,
    revisionNumber: true,
    currency: true,
    netMinor: true,
    taxMinor: true,
    grossMinor: true,
    contentHash: true,
    acceptanceDecisionId: true,
    documentsJson: true,
    status: true,
    holdReasonCode: true,
    orderReference: true,
    issuer: true,
    issuerConnectionId: true,
    issuerLockedAt: true,
    version: true,
    offeredByUserId: true,
    offeredAt: true,
    updatedAt: true,
    /** P06.3d: the buyer as offered, so the queue names whom to invoice. */
    revision: { select: { buyerJson: true } },
} as const;

export type IntentRow = Prisma.CrmInvoiceIntentGetPayload<{ select: typeof intentSelect }>;

export const eventSelect = {
    id: true,
    intentId: true,
    kind: true,
    fromStatus: true,
    toStatus: true,
    toVersion: true,
    reasonCode: true,
    batchId: true,
    linkId: true,
    attemptId: true,
    intentNote: true,
    actorUserId: true,
    commandId: true,
    commandFingerprint: true,
    createdAt: true,
} as const;

export type EventRow = Prisma.CrmInvoiceIntentEventGetPayload<{ select: typeof eventSelect }>;

/** A reason a person may choose. */
function chosenHoldReasonOf(value: string | null): CrmInvoiceIntentHoldReason | null {
    return value !== null && (CRM_INVOICE_INTENT_HOLD_REASONS as readonly string[]).includes(value)
        ? (value as CrmInvoiceIntentHoldReason)
        : null;
}

/** A stored reason, CRM's own included. */
function holdReasonOf(value: string | null): CrmInvoiceIntentRecordedHoldReason | null {
    return value === CRM_INVOICE_ERP_HOLD_REASON ? value : chosenHoldReasonOf(value);
}

function documentsOf(json: Prisma.JsonValue): CrmInvoiceIntentDocument[] {
    if (!Array.isArray(json)) return [];
    const out: CrmInvoiceIntentDocument[] = [];
    for (const entry of json) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const e = entry as Record<string, unknown>;
        if (typeof e.documentId === 'string' && typeof e.sha256 === 'string' && (e.locale === 'BG' || e.locale === 'EN')) {
            out.push({ documentId: e.documentId, locale: e.locale, sha256: e.sha256 });
        }
    }
    return out;
}

export function issuerOf(value: string | null): CrmInvoiceIssuer | null {
    return value !== null && (CRM_INVOICE_ISSUERS as readonly string[]).includes(value) ? (value as CrmInvoiceIssuer) : null;
}

export function toView(row: IntentRow): CrmInvoiceIntentView {
    return {
        id: row.id,
        quoteId: row.quoteId,
        revisionId: row.revisionId,
        dealId: row.dealId,
        accountId: row.accountId,
        contractVersion: row.contractVersion,
        quoteReference: quoteReference(row.quoteNumber),
        buyerName: buyerOf(row.revision.buyerJson).name,
        quoteNumber: row.quoteNumber,
        revisionNumber: row.revisionNumber,
        currency: row.currency,
        netMinor: row.netMinor,
        taxMinor: row.taxMinor,
        grossMinor: row.grossMinor,
        contentHash: row.contentHash,
        acceptanceDecisionId: row.acceptanceDecisionId,
        documents: documentsOf(row.documentsJson),
        status: row.status,
        holdReasonCode: holdReasonOf(row.holdReasonCode),
        orderReference: row.orderReference,
        issuer: issuerOf(row.issuer),
        issuerConnectionId: row.issuerConnectionId,
        issuerLockedAt: row.issuerLockedAt,
        version: row.version,
        offeredByUserId: row.offeredByUserId,
        offeredAt: row.offeredAt,
        updatedAt: row.updatedAt,
    };
}

export function toEventView(row: EventRow): CrmInvoiceIntentEventView {
    return {
        id: row.id,
        kind: row.kind,
        fromStatus: row.fromStatus,
        toStatus: row.toStatus,
        toVersion: row.toVersion,
        reasonCode: row.reasonCode,
        batchId: row.batchId,
        linkId: row.linkId,
        attemptId: row.attemptId,
        note: row.intentNote,
        actorUserId: row.actorUserId,
        createdAt: row.createdAt,
    };
}

export const linkSelect = {
    id: true,
    intentId: true,
    linkSource: true,
    connectionId: true,
    attemptId: true,
    providerInvoiceId: true,
    externalIssuer: true,
    externalIssuerKey: true,
    externalReference: true,
    externalReferenceKey: true,
    sourceTimestamp: true,
    state: true,
    reviewReasonCode: true,
    conflictingIntentId: true,
    linkNote: true,
    recordedByUserId: true,
    recordedAt: true,
    settledByUserId: true,
    settledAt: true,
    settleReasonCode: true,
    supersededByLinkId: true,
    commandId: true,
    commandFingerprint: true,
} as const;

export type LinkRow = Prisma.CrmInvoiceLinkGetPayload<{ select: typeof linkSelect }>;

export function toLinkView(row: LinkRow): CrmInvoiceLinkView {
    return {
        id: row.id,
        intentId: row.intentId,
        linkSource: row.linkSource === 'PROVIDER' || row.linkSource === 'ERP' ? row.linkSource : 'MANUAL',
        connectionId: row.connectionId,
        attemptId: row.attemptId,
        providerInvoiceId: row.providerInvoiceId,
        externalIssuer: row.externalIssuer,
        externalReference: row.externalReference,
        sourceTimestamp: row.sourceTimestamp,
        state: row.state,
        reviewReasonCode: row.reviewReasonCode === 'REFERENCE_DIFFERS' || row.reviewReasonCode === 'REFERENCE_ON_ANOTHER_INTENT'
            || row.reviewReasonCode === 'ISSUED_BY_ERP'
            ? row.reviewReasonCode
            : null,
        conflictingIntentId: row.conflictingIntentId,
        note: row.linkNote,
        recordedByUserId: row.recordedByUserId,
        recordedAt: row.recordedAt,
        settledByUserId: row.settledByUserId,
        settledAt: row.settledAt,
        settleReasonCode: row.settleReasonCode,
        supersededByLinkId: row.supersededByLinkId,
    };
}

export const attemptSelect = {
    id: true,
    intentId: true,
    connectionId: true,
    attemptNumber: true,
    contractVersion: true,
    requestHash: true,
    attemptReference: true,
    state: true,
    outcomeCode: true,
    answerStatus: true,
    providerInvoiceId: true,
    providerInvoiceNumber: true,
    linkId: true,
    dispatchedAt: true,
    answeredAt: true,
    startedByUserId: true,
    commandId: true,
    commandFingerprint: true,
    version: true,
    resolvedByUserId: true,
    resolvedAt: true,
    resolutionReasonCode: true,
    attemptNote: true,
    bookCheckedAt: true,
    resolveCommandId: true,
    resolveCommandFingerprint: true,
    recoveredFromBookAt: true,
} as const;

export type AttemptRow = Prisma.CrmInvoiceAttemptGetPayload<{ select: typeof attemptSelect }>;

export function toAttemptView(row: AttemptRow, now: Date = new Date()): CrmInvoiceAttemptView {
    return {
        id: row.id,
        intentId: row.intentId,
        connectionId: row.connectionId,
        attemptNumber: row.attemptNumber,
        contractVersion: row.contractVersion,
        requestHash: row.requestHash,
        attemptReference: row.attemptReference,
        state: row.state,
        effectiveState: effectiveAttemptState(row, now, CRM_INVOICE_DISPATCH_GRACE_MS),
        outcomeCode: row.outcomeCode,
        answerStatus: row.answerStatus,
        providerInvoiceId: row.providerInvoiceId,
        providerInvoiceNumber: row.providerInvoiceNumber,
        linkId: row.linkId,
        dispatchedAt: row.dispatchedAt,
        answeredAt: row.answeredAt,
        startedByUserId: row.startedByUserId,
        version: row.version,
        resolvedByUserId: row.resolvedByUserId,
        resolvedAt: row.resolvedAt,
        resolutionReasonCode: row.resolutionReasonCode,
        note: row.attemptNote,
        bookCheckedAt: row.bookCheckedAt,
        recoveredFromBookAt: row.recoveredFromBookAt,
    };
}

/**
 * Whether finance may start an issue attempt on the intent now (P07.3a): a
 * queued intent whose issuer is not fixed yet, or one issuing through a
 * connection whose attempts all ended without an invoice (refused, not sent,
 * or reconciled as not issued). An attempt being sent or unknown blocks it
 * until it is reconciled, and an invoice ERP issued for it until that one is
 * settled.
 */
export function mayStartIssue(
    intent: Pick<IntentRow, 'status' | 'issuer'>,
    attempts: readonly CrmInvoiceAttemptView[],
    erpInvoiceOpen: boolean,
): boolean {
    if (!CRM_ACCOUNTING_WRITES_ACTIVE || erpInvoiceOpen) return false;
    const blocked = attempts.some((a) => a.effectiveState === 'DISPATCHING' || a.effectiveState === 'UNKNOWN' || a.effectiveState === 'ACCEPTED' || a.effectiveState === 'RESOLVED_LINKED');
    if (blocked) return false;
    if (intent.status === 'QUEUED') return intent.issuer === null;
    return intent.status === 'ISSUING' && intent.issuer === 'CONNECTION';
}

/** `H-0001`. */
export function handoffReference(batchNumber: number): string {
    return `H-${String(batchNumber).padStart(4, '0')}`;
}

export function sha256Of(value: unknown): string {
    return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}

// ─── Eligibility ────────────────────────────────────────────────────────────

/**
 * Why a revision the caller can see is not offered, or null. The caller's
 * right to work the deal is asked last, and separately, so its refusal is
 * recorded. The evidence chain asks the same question of every accepted quote
 * finance has not received.
 */
export function exclusionOf(
    ctx: RequestContext,
    row: RevisionWithQuote,
    deal: { stage: { kind: string }; account: { visibility: string } },
): 'NOT_ACCEPTED' | 'INTEGRITY' | 'ACCOUNT_PRIVATE' | 'DEAL_LOST' | null {
    if (row.status !== 'ACCEPTED') return 'NOT_ACCEPTED';
    if (viewOf(ctx, row, utcToday()).integrity !== 'VERIFIED') return 'INTEGRITY';
    if (deal.account.visibility !== 'TEAM') return 'ACCOUNT_PRIVATE';
    if (deal.stage.kind === 'LOST') return 'DEAL_LOST';
    return null;
}

function excluded(revisionId: string | null, code: CrmInvoiceIntentExclusion, orderId: string | null = null): CrmInvoiceIntentOutcome {
    return { revisionId, orderId, outcome: 'EXCLUDED', intent: null, exclusion: { code, message: EXCLUSION_MESSAGE[code] } };
}

async function readIntentByRevision(db: PrismaTx, tenantId: string, revisionId: string): Promise<IntentRow | null> {
    return db.crmInvoiceIntent.findFirst({ where: { tenantId, revisionId }, select: intentSelect });
}

type Checked =
    | { kind: 'existing'; intent: IntentRow }
    | { kind: 'excluded'; code: CrmInvoiceIntentExclusion }
    | { kind: 'eligible'; row: RevisionWithQuote };

/** The revision with its quote under the deal's visibility, or null. */
function readVisibleRevision(db: PrismaTx, ctx: RequestContext, revisionId: string): Promise<RevisionWithQuote | null> {
    return db.crmQuoteRevision.findFirst({
        where: { id: revisionId, tenantId: ctx.tenantId, quote: { deal: visibleDealWhere(ctx) } },
        select: revisionWithQuoteSelect,
    });
}

async function checkOne(ctx: RequestContext, revisionId: string): Promise<Checked> {
    if (!isRecordId(revisionId)) return { kind: 'excluded', code: 'NOT_FOUND' };
    return runInTenantContext(ctx, async (db): Promise<Checked> => {
        const row = await readVisibleRevision(db, ctx, revisionId);
        if (!row) return { kind: 'excluded', code: 'NOT_FOUND' };
        const existing = await readIntentByRevision(db, ctx.tenantId, revisionId);
        if (existing) return { kind: 'existing', intent: existing };
        const deal = await readVisibleDeal(db, ctx, row.quote.dealId);
        const code = exclusionOf(ctx, row, deal) ?? (await orderExclusionInTx(db, ctx.tenantId, revisionId));
        if (code) return { kind: 'excluded', code };
        try {
            await assertMayWorkDeal(ctx, deal);
        } catch (err) {
            if (err instanceof ForbiddenError) return { kind: 'excluded', code: 'NOT_YOURS' };
            throw err;
        }
        return { kind: 'eligible', row };
    });
}

function existing(revisionId: string, row: IntentRow, orderReference: string | null): CrmInvoiceIntentOutcome {
    return {
        revisionId,
        orderId: null,
        outcome: 'EXISTING',
        intent: toView(row),
        exclusion: null,
        orderReferenceDiffers: orderReference !== null && row.orderReference !== orderReference,
    };
}

async function offerOne(
    ctx: RequestContext,
    revisionId: string,
    locale: QuoteDocumentLocale,
    orderReference: string | null,
): Promise<CrmInvoiceIntentOutcome> {
    const checked = await checkOne(ctx, revisionId);
    if (checked.kind === 'excluded') return excluded(revisionId, checked.code);
    if (checked.kind === 'existing') return existing(revisionId, checked.intent, orderReference);

    // The offer PDF the handoff names, stored before the intent is written
    // (rendering and the object-store write stay outside the transaction).
    await ensureStoredQuoteDocument(ctx, checked.row, locale);

    return runInTenantContext(ctx, async (db): Promise<CrmInvoiceIntentOutcome> => {
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `crm-invoice-intent:${ctx.tenantId}:${revisionId}`);
        const raced = await readIntentByRevision(db, ctx.tenantId, revisionId);
        if (raced) return existing(revisionId, raced, orderReference);

        // Asked again under the lock: an accepted revision is final, but the
        // deal and its account can move while the PDF was being stored.
        const row = await readVisibleRevision(db, ctx, revisionId);
        if (!row) return excluded(revisionId, 'NOT_FOUND');
        const deal = await readVisibleDeal(db, ctx, row.quote.dealId);
        const code = exclusionOf(ctx, row, deal) ?? (await orderExclusionInTx(db, ctx.tenantId, revisionId));
        if (code) return excluded(revisionId, code);
        if (!mayWorkDeal(ctx, deal)) return excluded(revisionId, 'NOT_YOURS');

        const [acceptance, documents] = await Promise.all([
            db.crmQuoteDecision.findFirst({
                where: { tenantId: ctx.tenantId, revisionId, action: 'ACCEPT' },
                orderBy: { decisionNumber: 'desc' },
                select: { id: true },
            }),
            db.crmQuoteDocument.findMany({
                where: { tenantId: ctx.tenantId, revisionId, contentHash: row.contentHash },
                orderBy: { locale: 'asc' },
                take: 10,
                select: { id: true, locale: true, sha256: true },
            }),
        ]);
        if (!acceptance) return excluded(revisionId, 'NOT_ACCEPTED');
        const documentsJson = documents.map((d) => ({ documentId: d.id, locale: d.locale, sha256: d.sha256 }));

        const intent = await db.crmInvoiceIntent.create({
            data: {
                tenantId: ctx.tenantId,
                quoteId: row.quote.id,
                revisionId,
                dealId: deal.id,
                accountId: deal.accountId,
                contractVersion: CRM_INVOICE_INTENT_CONTRACT,
                quoteNumber: row.quote.quoteNumber,
                revisionNumber: row.revisionNumber,
                currency: row.currency,
                netMinor: row.netMinor,
                taxMinor: row.taxMinor,
                grossMinor: row.grossMinor,
                contentHash: row.contentHash,
                acceptanceDecisionId: acceptance.id,
                documentsJson,
                orderReference,
                offeredByUserId: ctx.userId,
            },
            select: intentSelect,
        });
        await db.crmInvoiceIntentEvent.create({
            data: {
                tenantId: ctx.tenantId,
                intentId: intent.id,
                kind: 'OFFERED',
                fromStatus: null,
                toStatus: 'QUEUED',
                toVersion: 1,
                actorUserId: ctx.userId,
                // `/` is outside every caller's key alphabet: the offer's own step.
                commandId: `offer/${revisionId}`,
                commandFingerprint: sha256Of({ scope: 'offer', revisionId, contentHash: row.contentHash, orderReference }),
            },
        });
        await logEvent(db, ctx, {
            action: 'CRM_INVOICE_INTENT_OFFERED',
            entityType: 'CrmInvoiceIntent',
            entityId: intent.id,
            details: 'Accepted quote handed to finance',
            detailsJson: {
                category: 'custom',
                event: 'crm_invoice_intent_offered',
                quoteId: row.quote.id,
                dealId: deal.id,
                revisionId,
                contractVersion: CRM_INVOICE_INTENT_CONTRACT,
                currency: row.currency,
                netMinor: row.netMinor,
                taxMinor: row.taxMinor,
                grossMinor: row.grossMinor,
                contentHash: row.contentHash,
                acceptanceDecisionId: acceptance.id,
                documents: documentsJson.map((d) => ({ locale: d.locale, sha256: d.sha256 })),
                hasOrderReference: orderReference !== null,
            },
        });
        return { revisionId, orderId: null, outcome: 'CREATED', intent: toView(intent), exclusion: null, orderReferenceDiffers: false };
    }).catch((err: unknown) => {
        // A policy changed between the check under the lock and the insert:
        // the database refused it (`crm_invoice_intent_order_guard`), and the
        // row says why rather than failing the whole offer.
        const orderCode = orderExclusionOfDbError(err);
        if (orderCode) return excluded(revisionId, orderCode);
        throw err;
    });
}

/** Each order reference names a revision or an order of the offer, as one line of at most 100 characters. */
function parseOrderReferences(ids: readonly string[], input: Record<string, string> | null | undefined): Map<string, string> {
    const out = new Map<string, string>();
    if (!input) return out;
    for (const [revisionId, raw] of Object.entries(input)) {
        if (!ids.includes(revisionId)) {
            throw badRequest('An order reference names a revision of the offer.', {
                reason: 'CRM_INVOICE_INTENT_ORDER_REFERENCE_REVISION',
                field: 'orderReferences',
            });
        }
        const text = singleLineText(raw);
        if (text === null) continue;
        if (text.length > CRM_INVOICE_INTENT_ORDER_REFERENCE_MAX) {
            throw badRequest('The text is too long.', {
                reason: 'CRM_TEXT_TOO_LONG',
                field: 'orderReferences',
                max: CRM_INVOICE_INTENT_ORDER_REFERENCE_MAX,
            });
        }
        out.set(revisionId, text);
    }
    return out;
}

/**
 * Offer accepted quote revisions to finance, one row per id in the order
 * given. The same revision offered again, by anybody, answers the intent it
 * already has (`EXISTING`).
 */
export async function offerCrmInvoiceIntents(ctx: RequestContext, input: OfferCrmInvoiceIntentsInput): Promise<{ rows: CrmInvoiceIntentOutcome[] }> {
    await assertCrm(ctx, 'view', 'CrmInvoiceIntent');
    await assertCrm(ctx, 'deals_manage', 'CrmInvoiceIntent');
    const revisionIds = Array.isArray(input.revisionIds) ? input.revisionIds : [];
    const orderIds = Array.isArray(input.orderIds) ? input.orderIds : [];
    const ids = [...revisionIds, ...orderIds];
    if (ids.length === 0 || ids.length > CRM_INVOICE_INTENT_BATCH_MAX) {
        throw badRequest(`Name 1 to ${CRM_INVOICE_INTENT_BATCH_MAX} revisions or orders.`, { reason: 'CRM_INVOICE_INTENT_BATCH', max: CRM_INVOICE_INTENT_BATCH_MAX });
    }
    if (new Set(ids).size !== ids.length) {
        throw badRequest('A revision or an order is named once.', { reason: 'CRM_INVOICE_INTENT_BATCH_DUPLICATE' });
    }
    const locale = parseQuoteDocumentLocale(input.documentLocale ?? 'bg');
    const orderReferences = parseOrderReferences(ids, input.orderReferences);
    const rows: CrmInvoiceIntentOutcome[] = [];
    for (const revisionId of revisionIds) {
        rows.push(await offerOne(ctx, revisionId, locale, orderReferences.get(revisionId) ?? null));
    }
    for (const orderId of orderIds) {
        rows.push(await offerOrder(ctx, orderId, locale, orderReferences.get(orderId) ?? null));
    }
    return { rows };
}

/**
 * Offer a confirmed sales order's revision (P10.1): the same intent a
 * direct offer of the revision makes or already made. An order the caller
 * cannot see is `NOT_FOUND`; a draft is `ORDER_NOT_CONFIRMED`; a cancelled
 * one `ORDER_CANCELLED`.
 */
async function offerOrder(
    ctx: RequestContext,
    orderId: string,
    locale: QuoteDocumentLocale,
    orderReference: string | null,
): Promise<CrmInvoiceIntentOutcome> {
    if (!isRecordId(orderId)) return excluded(null, 'NOT_FOUND', orderId);
    const order = await runInTenantContext(ctx, (db) => db.crmSalesOrder.findFirst({
        where: { id: orderId, tenantId: ctx.tenantId, revision: { quote: { deal: visibleDealWhere(ctx) } } },
        select: { revisionId: true, status: true, orderNumber: true, customerReference: true },
    }));
    if (!order) return excluded(null, 'NOT_FOUND', orderId);
    if (order.status === 'DRAFT') return excluded(order.revisionId, 'ORDER_NOT_CONFIRMED', orderId);
    if (order.status === 'CANCELLED') return excluded(order.revisionId, 'ORDER_CANCELLED', orderId);
    const reference = orderReference ?? order.customerReference ?? salesOrderReference(order.orderNumber);
    const row = await offerOne(ctx, order.revisionId, locale, reference);
    return { ...row, orderId };
}

// ─── Reads ──────────────────────────────────────────────────────────────────

/**
 * Read an intent the caller may see: any intent for a finance reviewer,
 * otherwise only one whose deal the caller sees (404 alike).
 */
export async function readVisibleIntent(db: PrismaTx, ctx: RequestContext, intentId: string): Promise<IntentRow> {
    if (!isRecordId(intentId)) throw notFound('Invoice intent not found.', { reason: 'CRM_INVOICE_INTENT_NOT_FOUND' });
    const where: Prisma.CrmInvoiceIntentWhereInput = isCrmFinanceReviewer(ctx)
        ? { id: intentId, tenantId: ctx.tenantId }
        : { id: intentId, tenantId: ctx.tenantId, revision: { quote: { deal: visibleDealWhere(ctx) } } };
    const row = await db.crmInvoiceIntent.findFirst({ where, select: intentSelect });
    if (!row) throw notFound('Invoice intent not found.', { reason: 'CRM_INVOICE_INTENT_NOT_FOUND' });
    return row;
}

function parseCursor(cursor: string | null | undefined): { offeredAt: Date; id: string } | null {
    if (!cursor) return null;
    const [at, id] = cursor.split('_');
    const when = at ? new Date(Number(at)) : null;
    if (!when || Number.isNaN(when.getTime()) || !isRecordId(id)) {
        throw badRequest('That is not a page cursor.', { reason: 'CRM_CURSOR_INVALID', field: 'cursor' });
    }
    return { offeredAt: when, id };
}

/** The finance queue, newest offer first. Finance reviewers only. */
export async function listCrmInvoiceIntents(ctx: RequestContext, input: CrmInvoiceIntentListInput = {}): Promise<CrmInvoiceIntentPage> {
    await assertCrmFinanceReviewer(ctx);
    const status = input.status ?? null;
    if (status !== null && !(CRM_INVOICE_INTENT_STATUSES as readonly string[]).includes(status)) {
        throw badRequest('That is not a finance queue status.', { reason: 'CRM_INVOICE_INTENT_STATUS', field: 'status' });
    }
    const currency = input.currency ? input.currency.trim().toUpperCase() : null;
    if (currency !== null && !/^[A-Z]{3}$/.test(currency)) {
        throw badRequest('That is not a currency code.', { reason: 'CRM_INVOICE_INTENT_CURRENCY', field: 'currency' });
    }
    const limit = Math.min(Math.max(Math.trunc(input.limit ?? 50), 1), CRM_INVOICE_INTENT_PAGE_MAX);
    const after = parseCursor(input.cursor);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.crmInvoiceIntent.findMany({
            where: {
                tenantId: ctx.tenantId,
                ...(status ? { status: status as CrmInvoiceIntentStatus } : {}),
                ...(currency ? { currency } : {}),
                ...(after
                    ? { OR: [{ offeredAt: { lt: after.offeredAt } }, { offeredAt: after.offeredAt, id: { lt: after.id } }] }
                    : {}),
            },
            orderBy: [{ offeredAt: 'desc' }, { id: 'desc' }],
            take: limit + 1,
            select: intentSelect,
        });
        const page = rows.slice(0, limit);
        const last = page[page.length - 1];
        return {
            items: page.map(toView),
            nextCursor: rows.length > limit && last ? `${last.offeredAt.getTime()}_${last.id}` : null,
        };
    });
}

export const storedDocumentSelect = {
    id: true,
    revisionId: true,
    locale: true,
    sha256: true,
    contentHash: true,
    fileRecord: { select: { sha256: true } },
} as const;

export type StoredDocumentRow = Prisma.CrmQuoteDocumentGetPayload<{ select: typeof storedDocumentSelect }>;

async function reconcile(db: PrismaTx, ctx: RequestContext, intent: IntentRow, row: RevisionWithQuote): Promise<CrmInvoiceIntentReconciliation> {
    const stored = await db.crmQuoteDocument.findMany({
        where: { tenantId: ctx.tenantId, revisionId: intent.revisionId },
        take: 10,
        select: storedDocumentSelect,
    });
    return reconcileWith(ctx, intent, row, stored);
}

/**
 * How the intent, its accepted revision and the stored PDFs agree, from rows
 * already read (P07.1: a handoff reads them for every intent at once).
 */
export function reconcileWith(
    ctx: RequestContext,
    intent: IntentRow,
    row: RevisionWithQuote,
    stored: readonly StoredDocumentRow[],
): CrmInvoiceIntentReconciliation {
    const integrity = viewOf(ctx, row, utcToday()).integrity;
    const matchesRevision = intent.currency === row.currency
        && intent.netMinor === row.netMinor
        && intent.taxMinor === row.taxMinor
        && intent.grossMinor === row.grossMinor
        && intent.contentHash === row.contentHash
        && intent.revisionNumber === row.revisionNumber;
    const named = documentsOf(intent.documentsJson);
    const byId = new Map(stored.filter((d) => d.revisionId === intent.revisionId).map((d) => [d.id, d]));
    const documents = named.map((d) => {
        const found = byId.get(d.documentId);
        const state: CrmInvoiceIntentDocumentState = !found
            ? 'MISSING'
            : found.sha256 === d.sha256 && found.fileRecord.sha256 === d.sha256 && found.contentHash === intent.contentHash && found.locale === d.locale
                ? 'MATCH'
                : 'ALTERED';
        return { ...d, state };
    });
    const reconciled = integrity === 'VERIFIED' && matchesRevision && documents.length > 0 && documents.every((d) => d.state === 'MATCH');
    return { state: reconciled ? 'RECONCILED' : 'NEEDS_REVIEW', revisionIntegrity: integrity, matchesRevision, documents };
}

function mayHold(ctx: RequestContext, intent: IntentRow, deal: { ownerUserId: string | null } | null): boolean {
    if (intent.status !== 'QUEUED') return false;
    if (isCrmFinanceReviewer(ctx)) return true;
    return deal !== null && mayWorkDeal(ctx, deal);
}

/** One intent with its history, its reconciliation and the accepted revision. */
export async function getCrmInvoiceIntent(ctx: RequestContext, intentId: string): Promise<CrmInvoiceIntentDetail> {
    await assertCrm(ctx, 'view', 'CrmInvoiceIntent', intentId);
    return runInTenantContext(ctx, async (db) => {
        const intent = await readVisibleIntent(db, ctx, intentId);
        const [row, events, decision, deal, links, handoffRow, attemptRows, effectiveLink, order, erpNotices, reviewVoid] = await Promise.all([
            db.crmQuoteRevision.findFirst({
                where: { id: intent.revisionId, tenantId: ctx.tenantId },
                select: revisionWithQuoteSelect,
            }),
            db.crmInvoiceIntentEvent.findMany({
                where: { tenantId: ctx.tenantId, intentId: intent.id },
                orderBy: { toVersion: 'asc' },
                take: 500,
                select: eventSelect,
            }),
            db.crmQuoteDecision.findFirst({
                where: { tenantId: ctx.tenantId, id: intent.acceptanceDecisionId },
                select: { acceptanceMethod: true, customerAcceptedAt: true, acceptanceReference: true },
            }),
            db.crmDeal.findFirst({
                where: { tenantId: ctx.tenantId, id: intent.dealId, ...visibleDealWhere(ctx) },
                select: { ownerUserId: true },
            }),
            db.crmInvoiceLink.findMany({
                where: { tenantId: ctx.tenantId, intentId: intent.id },
                orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
                take: CRM_INVOICE_LINKS_SHOWN,
                select: linkSelect,
            }),
            db.crmInvoiceHandoffRow.findFirst({
                where: { tenantId: ctx.tenantId, intentId: intent.id, outcome: 'INCLUDED' },
                select: { batch: { select: { id: true, batchNumber: true, createdAt: true } } },
            }),
            db.crmInvoiceAttempt.findMany({
                where: { tenantId: ctx.tenantId, intentId: intent.id },
                orderBy: { attemptNumber: 'desc' },
                take: CRM_INVOICE_ATTEMPTS_SHOWN,
                select: attemptSelect,
            }),
            db.crmInvoiceLink.findFirst({
                where: { tenantId: ctx.tenantId, intentId: intent.id, state: 'EFFECTIVE' },
                select: { id: true, linkSource: true },
            }),
            readLiveOrderInTx(db, ctx.tenantId, intent.revisionId),
            db.crmInvoiceErpNotice.findMany({
                where: { tenantId: ctx.tenantId, intentId: intent.id },
                orderBy: [{ settledAt: { sort: 'desc', nulls: 'first' } }, { receivedAt: 'desc' }, { id: 'desc' }],
                take: CRM_INVOICE_ERP_NOTICES_SHOWN,
                select: erpNoticeSelect,
            }),
            intent.status === 'IN_REVIEW'
                ? db.crmInvoiceStatusFact.findFirst({
                      where: { tenantId: ctx.tenantId, intentId: intent.id, factKind: 'VOIDED', link: { state: 'IN_REVIEW' } },
                      select: { id: true },
                  })
                : null,
        ]);
        const finance = isCrmFinanceReviewer(ctx);
        const linked = intent.status === 'LINKED' && effectiveLink !== null;
        if (!row) throw notFound('Invoice intent not found.', { reason: 'CRM_INVOICE_INTENT_NOT_FOUND' });
        const now = new Date();
        const attempts = attemptRows.map((a) => toAttemptView(a, now));
        const attemptOpen = attemptRows.some((a) => a.state === 'DISPATCHING' || a.state === 'UNKNOWN');
        const erpInvoiceOpen = erpNotices.some((n) => n.settledAt === null);
        const restoreHeld = finance && erpInvoiceOpen && (await readOpenModuleDispatchHold(db, ctx.tenantId, 'CRM')) !== null;
        const reconciliation = await reconcile(db, ctx, intent, row);
        const status = await invoiceStatusInTx(db, ctx, intent, effectiveLink?.id ?? null, finance, now);
        return {
            intent: toView(intent),
            events: events.map(toEventView),
            reconciliation,
            revision: viewOf(ctx, row, utcToday()),
            acceptance: decision?.acceptanceMethod && decision.customerAcceptedAt
                ? { method: decision.acceptanceMethod, customerAcceptedAt: decision.customerAcceptedAt, reference: decision.acceptanceReference }
                : null,
            handoff: handoffRow
                ? {
                    batchId: handoffRow.batch.id,
                    batchReference: handoffReference(handoffRow.batch.batchNumber),
                    createdAt: handoffRow.batch.createdAt,
                }
                : null,
            links: links.map(toLinkView),
            attempts,
            erpInvoices: erpNotices.map((n) =>
                toErpNoticeView(n, erpNoticeFacts(n, intent, attemptOpen, effectiveLink?.linkSource ?? null, restoreHeld), finance)),
            reviewVoidedInErp: reviewVoid !== null,
            status,
            order: order
                ? { id: order.id, orderReference: salesOrderReference(order.orderNumber), status: order.status, confirmedAt: order.confirmedAt }
                : null,
            can: {
                hold: mayHold(ctx, intent, deal),
                release: intent.status === 'HELD' && finance && !erpInvoiceOpen,
                openQuote: deal !== null,
                // A connection's intent takes its invoice from its attempts and ERP's from ERP, never a typed reference.
                recordReference: finance && intent.issuer !== 'CONNECTION' && intent.issuer !== 'ERP' && !erpInvoiceOpen
                    && CRM_INVOICE_REFERENCE_FROM.includes(intent.status),
                decideReview: finance && intent.status === 'IN_REVIEW',
                issue: finance && reconciliation.state === 'RECONCILED' && mayStartIssue(intent, attempts, erpInvoiceOpen),
                reconcile: finance && attempts.some((a) => a.effectiveState === 'UNKNOWN'),
                settleErpInvoice: finance && erpInvoiceOpen,
                refreshBalance: finance && linked && effectiveLink?.linkSource === 'PROVIDER',
                recordBalance: finance && linked,
                recordFact: finance && linked,
            },
        };
    });
}

async function quoteInvoiceInTx(db: PrismaTx, ctx: RequestContext, intent: IntentRow): Promise<CrmQuoteInvoiceView | null> {
    if (intent.status !== 'LINKED' && intent.status !== 'IN_REVIEW') return null;
    const link = await db.crmInvoiceLink.findFirst({
        where: { tenantId: ctx.tenantId, intentId: intent.id, state: 'EFFECTIVE' },
        select: { id: true },
    });
    const { dimensions } = await invoiceStatusInTx(db, ctx, intent, link?.id ?? null, false);
    if (dimensions.issued !== 'ISSUED') return null;
    const { state, asOf, stale } = dimensions.payment;
    return { payment: state, asOf, stale, voided: dimensions.void.state === 'VOID' };
}

/**
 * The quote page's view of its accepted revision in the finance queue: the
 * intent if it has one, and whether the caller may offer the current
 * revision now. Called inside the quote read's transaction.
 */
export async function quoteFinanceViewInTx(
    db: PrismaTx,
    ctx: RequestContext,
    current: RevisionWithQuote,
    deal: { ownerUserId: string | null; stage: { kind: string }; account: { visibility: string } },
): Promise<CrmQuoteFinanceView> {
    const [intent, live, orderPolicy] = await Promise.all([
        db.crmInvoiceIntent.findFirst({
            where: { tenantId: ctx.tenantId, quoteId: current.quote.id },
            select: intentSelect,
        }),
        readLiveOrderInTx(db, ctx.tenantId, current.id),
        readOrderPolicyInTx(db, ctx.tenantId),
    ]);
    const order = live
        ? { id: live.id, orderNumber: live.orderNumber, orderReference: salesOrderReference(live.orderNumber), status: live.status, version: live.version }
        : null;
    const openRefusal: CrmQuoteOrderOpenRefusal | null = order
        ? 'ORDER_EXISTS'
        : exclusionOf(ctx, current, deal)
            ?? (mayWorkDeal(ctx, deal) ? null : 'NOT_YOURS')
            ?? (CRM_ORDER_CREATION_ACTIVE ? null : 'PAUSED');
    const orderOpen = { allowed: openRefusal === null, refusal: openRefusal };
    if (intent) {
        return {
            intent: {
                id: intent.id,
                revisionId: intent.revisionId,
                status: intent.status,
                holdReasonCode: holdReasonOf(intent.holdReasonCode),
                version: intent.version,
                offeredAt: intent.offeredAt,
                grossMinor: intent.grossMinor,
                currency: intent.currency,
            },
            invoice: await quoteInvoiceInTx(db, ctx, intent),
            offer: { allowed: false, refusal: 'ALREADY_OFFERED' },
            orderPolicy,
            order,
            orderOpen,
        };
    }
    const code = exclusionOf(ctx, current, deal)
        ?? (current.status === 'ACCEPTED' ? await orderExclusionInTx(db, ctx.tenantId, current.id) : null)
        ?? (mayWorkDeal(ctx, deal) ? null : 'NOT_YOURS');
    return { intent: null, invoice: null, offer: { allowed: code === null, refusal: code }, orderPolicy, order, orderOpen };
}

// ─── Hold and release ───────────────────────────────────────────────────────

const STATUS_STEP = {
    HELD: { kind: 'HELD', from: 'QUEUED', to: 'HELD' },
    RELEASED: { kind: 'RELEASED', from: 'HELD', to: 'QUEUED' },
} as const;

interface StepInput {
    kind: 'HELD' | 'RELEASED';
    reasonCode: CrmInvoiceIntentHoldReason | null;
    note: string | null;
    expectedVersion: number;
    commandId: string;
}

function parseStep(kind: 'HELD' | 'RELEASED', input: { reasonCode?: string; note?: string | null; expectedVersion: number; commandId: string }): StepInput {
    if (!CRM_COMMAND_KEY.test(input.commandId ?? '')) {
        throw badRequest('A command key is 8 to 200 letters, digits or . _ : -', { reason: 'CRM_COMMAND_ID_INVALID', field: 'commandId' });
    }
    if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
        throw badRequest('Name the version you read.', { reason: 'CRM_VERSION_INVALID', field: 'expectedVersion' });
    }
    const note = quoteText(input.note, CRM_INVOICE_INTENT_NOTE_MAX, 'note');
    let reasonCode: CrmInvoiceIntentHoldReason | null = null;
    if (kind === 'HELD') {
        reasonCode = chosenHoldReasonOf(input.reasonCode ?? null);
        if (!reasonCode) {
            throw badRequest('Choose why it is held.', { reason: 'CRM_INVOICE_INTENT_HOLD_REASON', field: 'reasonCode' });
        }
        if (reasonCode === 'OTHER' && !note) {
            throw badRequest('Say why it is held.', { reason: 'CRM_INVOICE_INTENT_HOLD_NOTE_REQUIRED', field: 'note' });
        }
    }
    return { kind, reasonCode, note, expectedVersion: input.expectedVersion, commandId: input.commandId };
}

async function applyStep(ctx: RequestContext, intentId: string, step: StepInput): Promise<CrmInvoiceIntentCommandResult> {
    const fingerprint = sha256Of({
        scope: step.kind,
        userId: ctx.userId ?? null,
        intentId,
        reasonCode: step.reasonCode,
        note: step.note,
        expectedVersion: step.expectedVersion,
    });
    const { from, to } = STATUS_STEP[step.kind];

    return runInTenantContext(ctx, async (db) => {
        const replayOf = async (recorded: EventRow): Promise<CrmInvoiceIntentCommandResult> => {
            if (recorded.intentId !== intentId || recorded.actorUserId !== ctx.userId || recorded.commandFingerprint !== fingerprint) {
                throw new ConflictError('That command id was already used for another step.', { reason: 'CRM_INVOICE_INTENT_COMMAND_REUSED' });
            }
            return { intent: toView(await readVisibleIntent(db, ctx, intentId)), event: toEventView(recorded), replayed: true };
        };
        const recordedCommand = () => db.crmInvoiceIntentEvent.findFirst({
            where: { tenantId: ctx.tenantId, commandId: step.commandId },
            select: eventSelect,
        });

        const prior = await recordedCommand();
        if (prior) return replayOf(prior);
        const intent = await readVisibleIntent(db, ctx, intentId);
        if (step.kind === 'RELEASED') {
            await assertCrmFinanceReviewer(ctx, 'CrmInvoiceIntent', intent.id);
            // Back in the queue it could be issued again: not while ERP's invoice waits.
            await db.$queryRawUnsafe('SELECT "id" FROM "CrmInvoiceIntent" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE', ctx.tenantId, intent.id);
            await assertNoOpenErpInvoice(db, ctx, intent.id);
        } else if (!isCrmFinanceReviewer(ctx)) {
            const deal = await readVisibleDeal(db, ctx, intent.dealId);
            await assertMayWorkDeal(ctx, deal);
        }

        const moved = await db.crmInvoiceIntent.updateMany({
            where: { id: intent.id, tenantId: ctx.tenantId, version: step.expectedVersion, status: from },
            data: {
                status: to,
                holdReasonCode: step.kind === 'HELD' ? step.reasonCode : null,
                version: { increment: 1 },
            },
        });
        if (moved.count === 0) {
            const raced = await recordedCommand();
            if (raced) return replayOf(raced);
            const latest = await readVisibleIntent(db, ctx, intentId);
            if (latest.version !== step.expectedVersion) {
                throw new ConflictError('The finance queue entry changed since you read it.', {
                    reason: 'CRM_STALE_VERSION',
                    latest: toView(latest),
                });
            }
            throw new ConflictError(step.kind === 'HELD' ? 'Only a queued entry is held.' : 'Only a held entry is released.', {
                reason: 'CRM_INVOICE_INTENT_STATE',
                status: latest.status,
            });
        }
        const event = await db.crmInvoiceIntentEvent.create({
            data: {
                tenantId: ctx.tenantId,
                intentId: intent.id,
                kind: step.kind,
                fromStatus: from,
                toStatus: to,
                toVersion: step.expectedVersion + 1,
                reasonCode: step.reasonCode,
                intentNote: step.note,
                actorUserId: ctx.userId,
                commandId: step.commandId,
                commandFingerprint: fingerprint,
            },
            select: eventSelect,
        });
        await logEvent(db, ctx, {
            action: step.kind === 'HELD' ? 'CRM_INVOICE_INTENT_HELD' : 'CRM_INVOICE_INTENT_RELEASED',
            entityType: 'CrmInvoiceIntent',
            entityId: intent.id,
            details: step.kind === 'HELD' ? 'Finance queue entry held for review' : 'Finance queue entry released',
            detailsJson: {
                category: 'custom',
                event: step.kind === 'HELD' ? 'crm_invoice_intent_held' : 'crm_invoice_intent_released',
                revisionId: intent.revisionId,
                dealId: intent.dealId,
                fromStatus: from,
                toStatus: to,
                toVersion: step.expectedVersion + 1,
                reasonCode: step.reasonCode,
            },
        });
        return { intent: toView(await readVisibleIntent(db, ctx, intentId)), event: toEventView(event), replayed: false };
    });
}

/**
 * Hold a queued intent for review with a closed reason (`OTHER` needs a
 * note): the deal's owner or a sales manager, or finance.
 */
export async function holdCrmInvoiceIntent(ctx: RequestContext, intentId: string, input: HoldCrmInvoiceIntentInput): Promise<CrmInvoiceIntentCommandResult> {
    await assertCrm(ctx, 'view', 'CrmInvoiceIntent', intentId);
    return applyStep(ctx, intentId, parseStep('HELD', input));
}

/** Release a held intent back to the queue: finance only. */
export async function releaseCrmInvoiceIntent(ctx: RequestContext, intentId: string, input: ReleaseCrmInvoiceIntentInput): Promise<CrmInvoiceIntentCommandResult> {
    await assertCrmFinanceReviewer(ctx, 'CrmInvoiceIntent', intentId);
    return applyStep(ctx, intentId, parseStep('RELEASED', input));
}
