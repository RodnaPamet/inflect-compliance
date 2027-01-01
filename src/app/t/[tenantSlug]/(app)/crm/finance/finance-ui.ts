/**
 * What the finance queue screens share (Inflect Business P06.3d, P07.1b,
 * P07.3c): the shapes the page hands its client (dates as ISO strings, as the
 * API returns them), each status's badge tone, the list's API paths, and the
 * hold, release, handoff, reference, review, issue, reconcile, balance and
 * fact bodies as the API takes them.
 *
 * Pure, so the server page, the client island and a rendered test import the
 * same thing.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { CrmInvoiceIntentDetail, CrmInvoiceIntentView, CrmInvoiceLinkView } from '@/app-layer/usecases/crm/invoice-intents';
import type {
    CrmInvoiceHandoffCommitResult,
    CrmInvoiceHandoffDetail,
    CrmInvoiceHandoffPreview,
    CrmInvoiceHandoffView,
} from '@/app-layer/usecases/crm/invoice-handoffs';
import type { CrmAccountingConnectionView } from '@/app-layer/usecases/crm/accounting-connections';
import type { CrmInvoiceAttemptCandidates, CrmInvoiceIssueResult, CrmInvoiceReconcileResult } from '@/app-layer/usecases/crm/invoice-issue';
import type { CrmLostBookInvoices } from '@/app-layer/usecases/crm/invoice-recovery';
import type { CrmInvoiceBalanceResult, CrmInvoiceFactResult } from '@/app-layer/usecases/crm/invoice-status';
import type {
    CrmInvoiceBalanceObservationView,
    CrmInvoiceStatusFactView,
    CrmInvoiceStatusView,
} from '@/app-layer/usecases/crm/invoice-status-view';
import type { CrmInvoiceAttemptView } from '@/app-layer/usecases/crm/invoice-intents';
import type { CrmEvidenceChainView } from '@/app-layer/usecases/crm/invoice-evidence-chain';
import type { CrmInvoiceErpNoticeView } from '@/app-layer/usecases/crm/invoice-erp-notice-view';
import type { CrmErpNoticeSettleCode } from '@/lib/crm/invoice-erp-notice';
import { parseYMD } from '@/components/ui/date-picker/date-utils';
import {
    CRM_INVOICE_FACT_CODES,
    factRefusal,
    liveObservations,
    type CrmInvoiceFactKind,
    type InvoiceBalanceObservationFacts,
    type InvoiceStatusFactFacts,
} from '@/lib/crm/invoice-status';
import type { Wire } from '../quotes/quote-ui';

export type IntentWire = Wire<CrmInvoiceIntentView>;
export type IntentDetailWire = Wire<CrmInvoiceIntentDetail>;
export type LinkWire = Wire<CrmInvoiceLinkView>;
export type ErpInvoiceWire = Wire<CrmInvoiceErpNoticeView>;
export type HandoffPreviewWire = Wire<CrmInvoiceHandoffPreview>;
export type HandoffWire = Wire<CrmInvoiceHandoffView>;
export type HandoffDetailWire = Wire<CrmInvoiceHandoffDetail>;
export type HandoffCommitWire = Wire<CrmInvoiceHandoffCommitResult>;

/** The server's statuses and hold reasons, spelled out; a unit test holds them to the server's. */
export const INTENT_STATUS_VALUES = ['QUEUED', 'HELD', 'HANDED_OFF', 'ISSUING', 'LINKED', 'IN_REVIEW'] as const;
export type IntentStatusValue = (typeof INTENT_STATUS_VALUES)[number];
export const INTENT_HOLD_REASON_VALUES = ['PRICE_ERROR', 'TAX_ERROR', 'BUYER_DETAILS', 'DUPLICATE', 'CUSTOMER_CHANGE', 'OTHER'] as const;
export type IntentHoldReasonValue = (typeof INTENT_HOLD_REASON_VALUES)[number];

export const INTENT_STATUS_VARIANT: Record<IntentStatusValue, StatusBadgeVariant> = {
    QUEUED: 'info',
    HELD: 'warning',
    HANDED_OFF: 'neutral',
    ISSUING: 'info',
    LINKED: 'success',
    IN_REVIEW: 'error',
};

export const RECONCILIATION_VARIANT: Record<CrmInvoiceIntentDetail['reconciliation']['state'], StatusBadgeVariant> = {
    RECONCILED: 'success',
    NEEDS_REVIEW: 'error',
};

export const DOCUMENT_STATE_VARIANT: Record<'MATCH' | 'MISSING' | 'ALTERED', StatusBadgeVariant> = {
    MATCH: 'success',
    MISSING: 'error',
    ALTERED: 'error',
};

/**
 * The message key naming an event's reason, read by its kind: a hold names a
 * hold reason, a reference held for review names why, and a decided review
 * names the decision's reason. `null` for a kind that carries none.
 */
export function eventReasonKey(kind: string, reasonCode: string | null): string | null {
    if (!reasonCode) return null;
    if (kind === 'HELD') return `crm.finance.holdReason.${reasonCode}`;
    if (kind === 'REVIEW_OPENED') return `crm.finance.reviewReason.${reasonCode}`;
    if (kind === 'REVIEW_RESOLVED') return `crm.finance.decisionReason.${reasonCode}`;
    return null;
}

/** One page of the queue: the API's default. */
export const INTENT_PAGE_SIZE = 50;

/** The list query the status filter names, read the same way on the server and in the browser. */
export function intentListQuery(raw: { status?: string | null }): { status?: IntentStatusValue } {
    const status = (INTENT_STATUS_VALUES as readonly string[]).includes(raw.status ?? '') ? (raw.status as IntentStatusValue) : undefined;
    return status ? { status } : {};
}

/** The API path of one page of the queue. */
export function intentListPath(query: ReturnType<typeof intentListQuery>, cursor?: string | null): string {
    const params = new URLSearchParams();
    if (query.status) params.set('status', query.status);
    params.set('limit', String(INTENT_PAGE_SIZE));
    if (cursor) params.set('cursor', cursor);
    return `/crm/finance/intents?${params.toString()}`;
}

/** The first 12 characters of a digest, enough to compare by eye with the PDF's footer. */
export function shortDigest(hex: string): string {
    return hex.slice(0, 12);
}

/** A hold as the API takes it, or the key of what is missing. `OTHER` needs a note. */
export function holdBody(
    draft: { reasonCode: string | null; note: string },
    expectedVersion: number,
    commandId: string,
): { ok: true; body: Record<string, unknown> } | { ok: false; missing: 'reason' | 'note' } {
    if (!draft.reasonCode) return { ok: false, missing: 'reason' };
    const note = draft.note.trim();
    if (draft.reasonCode === 'OTHER' && !note) return { ok: false, missing: 'note' };
    return { ok: true, body: { reasonCode: draft.reasonCode, ...(note ? { note } : {}), expectedVersion, commandId } };
}

/** A release as the API takes it. */
export function releaseBody(draft: { note: string }, expectedVersion: number, commandId: string): Record<string, unknown> {
    const note = draft.note.trim();
    return { ...(note ? { note } : {}), expectedVersion, commandId };
}

// ─── The handoff (P07.1b) ───────────────────────────────────────────────────

/** Why the server leaves an entry out of a handoff, spelled out; a unit test holds them to the server's. */
export const HANDOFF_EXCLUSION_VALUES = ['NOT_FOUND', 'HELD', 'HANDED_OFF', 'ISSUING', 'LINKED', 'IN_REVIEW', 'NEEDS_REVIEW'] as const;
export type HandoffExclusionValue = (typeof HANDOFF_EXCLUSION_VALUES)[number];

/** At most this many entries in one handoff: the server's bound. */
export const HANDOFF_MAX = 100;

/** The queued entries a handoff is chosen from: one page of the queue at the server's bound. */
export function queuedForHandoffPath(): string {
    return `/crm/finance/intents?status=QUEUED&limit=${HANDOFF_MAX}`;
}

/** One page of handoffs. */
export const HANDOFF_PAGE_SIZE = 20;

/** The API path of one page of the handoff list. */
/** The evidence chain (roadmap F5): read-only, finance reviewers only. Dates arrive as ISO strings already. */
export const EVIDENCE_CHAIN_PATH = '/crm/finance/evidence-chain';
export type EvidenceChainWire = CrmEvidenceChainView;

export function handoffListPath(cursor?: string | null): string {
    const params = new URLSearchParams({ limit: String(HANDOFF_PAGE_SIZE) });
    if (cursor) params.set('cursor', cursor);
    return `/crm/finance/handoffs?${params.toString()}`;
}

/** The API path of a handoff's file; the route writes it in the reader's own language. */
export function handoffDownloadPath(batchId: string): string {
    return `/crm/finance/handoffs/${encodeURIComponent(batchId)}/download`;
}

/**
 * What names one handoff command: the entries chosen, in order. The dialog
 * keeps one command id while this stays the same, so a retry of the same
 * selection replays its first answer, and mints a new one when it changes,
 * because the server refuses a command id reused for another selection.
 */
export function handoffSelectionKey(intentIds: readonly string[]): string {
    return intentIds.join(',');
}

/** A handoff as the API takes it. */
export interface HandoffBody {
    intentIds: string[];
    commandId: string;
    /** The `contentHash` of the preview the person confirmed: the server refuses a commit whose plan differs from it. */
    expectedContentHash: string;
}

/** A handoff as the API takes it, naming the preview it confirms. */
export function handoffBody(intentIds: readonly string[], commandId: string, expectedContentHash: string): HandoffBody {
    return { intentIds: [...intentIds], commandId, expectedContentHash };
}

/** The refusal a handoff gets when the queue changed after its preview. */
export const HANDOFF_PREVIEW_CHANGED = 'CRM_INVOICE_HANDOFF_PREVIEW_CHANGED';

/**
 * The preview a `CRM_INVOICE_HANDOFF_PREVIEW_CHANGED` refusal carries: what
 * the same selection would hand off now, which the dialog shows in place of
 * the one the person confirmed. Null when the refusal carries none it can
 * show, so the dialog falls back to the server's sentence.
 */
export function changedHandoffPreviewOf(details: Readonly<Record<string, unknown>> | null): HandoffPreviewWire | null {
    const preview = details?.preview;
    if (!preview || typeof preview !== 'object' || Array.isArray(preview)) return null;
    const candidate = preview as Record<string, unknown>;
    if (typeof candidate.contentHash !== 'string' || !/^[0-9a-f]{64}$/.test(candidate.contentHash)) return null;
    if (!Array.isArray(candidate.rows) || !Array.isArray(candidate.totals) || typeof candidate.instructionCount !== 'number') return null;
    return preview as HandoffPreviewWire;
}

// ─── Invoice references (P07.1b) ────────────────────────────────────────────

/** A reference's states, the reasons one waits for review, and the reasons a review is decided by: the server's. */
export const LINK_STATE_VALUES = ['EFFECTIVE', 'IN_REVIEW', 'DISMISSED', 'SUPERSEDED'] as const;
export type LinkStateValue = (typeof LINK_STATE_VALUES)[number];
export const REVIEW_REASON_VALUES = ['REFERENCE_DIFFERS', 'REFERENCE_ON_ANOTHER_INTENT', 'ISSUED_BY_ERP'] as const;
export type ReviewReasonValue = (typeof REVIEW_REASON_VALUES)[number];
export const CONFIRM_REASON_VALUES = ['PRIOR_REFERENCE_WRONG', 'DISTINCT_INVOICES', 'ERP_INVOICE_STANDS', 'OTHER'] as const;
/** The confirmation that fits each reason a reference waits for. */
const CONFIRM_FITS: Record<ReviewReasonValue, (typeof CONFIRM_REASON_VALUES)[number]> = {
    REFERENCE_DIFFERS: 'PRIOR_REFERENCE_WRONG',
    REFERENCE_ON_ANOTHER_INTENT: 'DISTINCT_INVOICES',
    ISSUED_BY_ERP: 'ERP_INVOICE_STANDS',
};
export const DISMISS_REASON_VALUES = ['ENTERED_IN_ERROR', 'DUPLICATE', 'OTHER'] as const;
export type ReviewDecisionValue = 'CONFIRM' | 'DISMISS';

export const LINK_STATE_VARIANT: Record<LinkStateValue, StatusBadgeVariant> = {
    EFFECTIVE: 'success',
    IN_REVIEW: 'warning',
    DISMISSED: 'neutral',
    SUPERSEDED: 'neutral',
};

/** The issuer, number and note limits the server holds. */
export const REFERENCE_ISSUER_MAX = 120;
export const REFERENCE_NUMBER_MAX = 100;
export const REFERENCE_NOTE_MAX = 2000;

/**
 * The reasons a review may be decided by, as the server judges them: a
 * confirmation names the reason that fits why the reference waits (a
 * different number replaces a wrong one; a number on another entry is a
 * different invoice; ERP's invoice is the one), or another reason with a note; a dismissal names any
 * of its own.
 */
export function reviewReasonOptions(decision: ReviewDecisionValue | null, reviewReason: ReviewReasonValue | null): string[] {
    if (decision === 'DISMISS') return [...DISMISS_REASON_VALUES];
    if (decision !== 'CONFIRM') return [];
    return reviewReason ? [CONFIRM_FITS[reviewReason], 'OTHER'] : ['OTHER'];
}

/** The reference an entry in review waits on, if any. */
export function referenceInReview(links: readonly LinkWire[]): LinkWire | null {
    return links.find((l) => l.state === 'IN_REVIEW') ?? null;
}

/**
 * The time a reference's external record carries, from the day finance read
 * on the invoice: that day's UTC midnight, the instant the date picker holds
 * and `formatDate` shows back as the same day. Never later than now: in the
 * hours a reader east of UTC is already on a day UTC has not reached, today
 * is sent as now, because the server refuses a record from the future.
 */
export function sourceTimestampOf(day: string, now: number = Date.now()): string | null {
    const parsed = parseYMD(day);
    if (!parsed) return null;
    return new Date(Math.min(parsed.getTime(), now)).toISOString();
}

/** A reference as the API takes it, or the key of what is missing. */
export function referenceBody(
    draft: { issuer: string; reference: string; day: string; note: string },
    expectedVersion: number,
    commandId: string,
    now: number = Date.now(),
): { ok: true; body: Record<string, unknown> } | { ok: false; missing: 'issuer' | 'reference' | 'day' } {
    const issuer = draft.issuer.trim();
    if (!issuer) return { ok: false, missing: 'issuer' };
    const reference = draft.reference.trim();
    if (!reference) return { ok: false, missing: 'reference' };
    const sourceTimestamp = sourceTimestampOf(draft.day, now);
    if (!sourceTimestamp) return { ok: false, missing: 'day' };
    const note = draft.note.trim();
    return {
        ok: true,
        body: { externalIssuer: issuer, externalReference: reference, sourceTimestamp, ...(note ? { note } : {}), expectedVersion, commandId },
    };
}

/** A review decision as the API takes it, or the key of what is missing. `OTHER` needs a note. */
export function reviewBody(
    draft: { decision: ReviewDecisionValue | null; reasonCode: string | null; note: string },
    link: Pick<LinkWire, 'id' | 'reviewReasonCode'>,
    expectedVersion: number,
    commandId: string,
): { ok: true; body: Record<string, unknown> } | { ok: false; missing: 'decision' | 'reason' | 'note' } {
    if (!draft.decision) return { ok: false, missing: 'decision' };
    if (!draft.reasonCode || !reviewReasonOptions(draft.decision, link.reviewReasonCode).includes(draft.reasonCode)) {
        return { ok: false, missing: 'reason' };
    }
    const note = draft.note.trim();
    if (draft.reasonCode === 'OTHER' && !note) return { ok: false, missing: 'note' };
    return {
        ok: true,
        body: { linkId: link.id, decision: draft.decision, reasonCode: draft.reasonCode, ...(note ? { note } : {}), expectedVersion, commandId },
    };
}

/** An ERP invoice's settling as the API takes it, or the key of what is missing. `OTHER` needs a note. */
export function erpSettleBody(
    draft: { settleCode: CrmErpNoticeSettleCode | null; note: string },
    invoice: Pick<ErpInvoiceWire, 'id' | 'options'>,
    expectedVersion: number,
    commandId: string,
): { ok: true; body: Record<string, unknown> } | { ok: false; missing: 'decision' | 'note' } {
    if (!draft.settleCode || !invoice.options.includes(draft.settleCode)) return { ok: false, missing: 'decision' };
    const note = draft.note.trim();
    if (draft.settleCode === 'OTHER' && !note) return { ok: false, missing: 'note' };
    return { ok: true, body: { noticeId: invoice.id, settleCode: draft.settleCode, ...(note ? { note } : {}), expectedVersion, commandId } };
}

// ─── Issuing through an accounting connection (P07.3c) ──────────────────────

export type AttemptWire = Wire<CrmInvoiceAttemptView>;
export type IssueResultWire = Wire<CrmInvoiceIssueResult>;
export type ReconcileResultWire = Wire<CrmInvoiceReconcileResult>;
export type CandidatesWire = Wire<CrmInvoiceAttemptCandidates>;
export type CandidateWire = CandidatesWire['candidates'][number];
export type ConnectionWire = Wire<CrmAccountingConnectionView>;

/** An attempt's states, why one settled as it did, and how a reconciliation settled it: the server's, spelled out. */
export const ATTEMPT_STATE_VALUES = ['DISPATCHING', 'ACCEPTED', 'REFUSED', 'NOT_SENT', 'UNKNOWN', 'RESOLVED_LINKED', 'RESOLVED_NOT_ISSUED'] as const;
export type AttemptStateValue = (typeof ATTEMPT_STATE_VALUES)[number];
export const ATTEMPT_OUTCOME_VALUES = [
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
export const ATTEMPT_RESOLUTION_VALUES = ['TAGGED_IN_BOOK', 'MATCHED_IN_BOOK', 'NOT_IN_BOOK', 'OTHER'] as const;
export const RECONCILE_NOT_ISSUED_REASON_VALUES = ['NOT_IN_BOOK', 'OTHER'] as const;
export const RECONCILE_UNRESOLVED_VALUES = [
    'BOOK_UNREADABLE',
    'NOT_IN_BOOK',
    'AMOUNT_MISMATCH',
    'INVOICE_ON_ANOTHER_INTENT',
    'DIFFERS_FROM_NAMED_INVOICE',
    'TAGGED_INVOICE_FOUND',
    'CANDIDATES_FOUND',
    'SEARCH_INCOMPLETE',
    'NAMED_INVOICE_EXISTS',
] as const;
export const SEARCH_INCOMPLETE_VALUES = ['BOOK_UNREADABLE', 'ANSWERED_IN_TEXT', 'TRUNCATED'] as const;

export const ATTEMPT_STATE_VARIANT: Record<AttemptStateValue, StatusBadgeVariant> = {
    DISPATCHING: 'info',
    ACCEPTED: 'success',
    REFUSED: 'warning',
    NOT_SENT: 'neutral',
    UNKNOWN: 'error',
    RESOLVED_LINKED: 'success',
    RESOLVED_NOT_ISSUED: 'neutral',
};

/** The message key of a known code, or null: a code this build does not know is not shown as a raw string. */
function knownKey(prefix: string, values: readonly string[], code: string | null): string | null {
    return code && values.includes(code) ? `${prefix}.${code}` : null;
}

export function attemptOutcomeKey(code: string | null): string | null {
    return knownKey('crm.finance.attempt.outcome', ATTEMPT_OUTCOME_VALUES, code);
}

export function attemptResolutionKey(code: string | null): string | null {
    return knownKey('crm.finance.attempt.resolution', ATTEMPT_RESOLUTION_VALUES, code);
}

/**
 * The connections an issue may go through: in use and with writes on, and,
 * once the entry's issuer is fixed to a connection, that one alone. The server
 * decides again; this only keeps the list to what it could take.
 */
export function issueConnectionOptions(connections: readonly ConnectionWire[], issuerConnectionId: string | null): ConnectionWire[] {
    const usable = connections.filter((c) => c.disabledAt === null && c.writesEnabled);
    return issuerConnectionId ? usable.filter((c) => c.id === issuerConnectionId) : usable;
}

/** An issue as the API takes it, or what is missing. */
export function issueBody(
    connectionId: string | null,
    expectedVersion: number,
    commandId: string,
): { ok: true; body: { connectionId: string; expectedVersion: number; commandId: string } } | { ok: false; missing: 'connection' } {
    if (!connectionId) return { ok: false, missing: 'connection' };
    return { ok: true, body: { connectionId, expectedVersion, commandId } };
}

/** What an issue's answer means for the person who sent it, read from the attempt it settled. */
export function issueOutcomeOf(attempt: Pick<AttemptWire, 'effectiveState'>): 'ISSUED' | 'REFUSED' | 'NOT_SENT' | 'UNKNOWN' {
    switch (attempt.effectiveState) {
        case 'ACCEPTED':
        case 'RESOLVED_LINKED':
            return 'ISSUED';
        case 'REFUSED':
            return 'REFUSED';
        case 'NOT_SENT':
        case 'RESOLVED_NOT_ISSUED':
            return 'NOT_SENT';
        default:
            return 'UNKNOWN';
    }
}

/** The attempt whose outcome is unknown, if any: the one a reconciliation is about. The server allows one open attempt. */
export function unknownAttempt(attempts: readonly AttemptWire[]): AttemptWire | null {
    return attempts.find((a) => a.effectiveState === 'UNKNOWN') ?? null;
}

/** The API path of the book search for one attempt. */
export function attemptCandidatesPath(intentId: string, attemptId: string): string {
    return `/crm/finance/intents/${encodeURIComponent(intentId)}/attempts/${encodeURIComponent(attemptId)}/candidates`;
}

/** A candidate finance may name as the attempt's invoice: its figures are the entry's and no other entry holds it. */
export function candidateMayBeLinked(c: Pick<CandidateWire, 'matchesFigures' | 'linkedIntentId'>): boolean {
    return c.matchesFigures && c.linkedIntentId === null;
}

/** The book's invoice id, as the server takes it: digits only. */
export const BOOK_INVOICE_ID = /^[0-9]{1,18}$/;

export type ReconcileChoice = 'LINK' | 'NOT_ISSUED';

/**
 * A reconciliation as the API takes it, or what is missing. LINK names the
 * book's invoice id and the day it carries, and a note when the invoice does
 * not carry the attempt's tag; NOT_ISSUED names a reason, and OTHER a note.
 */
export function reconcileBody(
    draft: { resolution: ReconcileChoice | null; externalReference: string; day: string; untagged: boolean; reasonCode: string | null; note: string },
    attempt: Pick<AttemptWire, 'id' | 'version'>,
    commandId: string,
    now: number = Date.now(),
): { ok: true; body: Record<string, unknown> } | { ok: false; missing: 'resolution' | 'reference' | 'day' | 'reason' | 'note' } {
    const note = draft.note.trim();
    const base = { attemptId: attempt.id, expectedVersion: attempt.version, commandId };
    if (draft.resolution === 'LINK') {
        const externalReference = draft.externalReference.trim();
        if (!BOOK_INVOICE_ID.test(externalReference)) return { ok: false, missing: 'reference' };
        const sourceTimestamp = sourceTimestampOf(draft.day, now);
        if (!sourceTimestamp) return { ok: false, missing: 'day' };
        if (draft.untagged && !note) return { ok: false, missing: 'note' };
        return { ok: true, body: { ...base, resolution: 'LINK', externalReference, sourceTimestamp, ...(note ? { note } : {}) } };
    }
    if (draft.resolution === 'NOT_ISSUED') {
        if (!draft.reasonCode || !(RECONCILE_NOT_ISSUED_REASON_VALUES as readonly string[]).includes(draft.reasonCode)) return { ok: false, missing: 'reason' };
        if (draft.reasonCode === 'OTHER' && !note) return { ok: false, missing: 'note' };
        return { ok: true, body: { ...base, resolution: 'NOT_ISSUED', reasonCode: draft.reasonCode, ...(note ? { note } : {}) } };
    }
    return { ok: false, missing: 'resolution' };
}

// ─── An invoice a database restore lost the attempt of (P13 follow-up) ──────

/** The lost invoices, read while CRM is held after a restore: empty otherwise, and no book is read then. */
export const LOST_INVOICES_PATH = '/crm/finance/book-recoveries';
export type LostInvoicesWire = Wire<CrmLostBookInvoices>;
export type LostInvoiceWire = LostInvoicesWire['invoices'][number];
export type LostCandidateWire = LostInvoiceWire['candidates'][number];

/** What names one lost invoice in the dialog: its book and its tag, because two books may use one id. */
export function lostInvoiceKey(invoice: Pick<LostInvoiceWire, 'connectionId' | 'attemptReference'>): string {
    return `${invoice.connectionId} ${invoice.attemptReference}`;
}

/** The entries finance may record the invoice on as they stand. The server decides again. */
export function recoverableCandidates(invoice: LostInvoiceWire | null): LostCandidateWire[] {
    return (invoice?.candidates ?? []).filter((c) => c.blocked === null);
}

/** A recovery as the API takes it, naming the invoice by its id in the book, or what is missing. */
export function recoveryBody(
    invoice: LostInvoiceWire | null,
    candidate: LostCandidateWire | null,
    commandId: string,
):
    | { ok: true; body: { connectionId: string; intentId: string; expectedVersion: number; externalReference: string; commandId: string } }
    | { ok: false; missing: 'invoice' | 'entry' } {
    if (!invoice) return { ok: false, missing: 'invoice' };
    if (!candidate || candidate.blocked !== null) return { ok: false, missing: 'entry' };
    return {
        ok: true,
        body: {
            connectionId: invoice.connectionId,
            intentId: candidate.intentId,
            expectedVersion: candidate.version,
            externalReference: invoice.externalId,
            commandId,
        },
    };
}

// ─── The invoice's standing (P07.3c over P07.3b) ────────────────────────────

export type StatusWire = Wire<CrmInvoiceStatusView>;
export type ObservationWire = Wire<CrmInvoiceBalanceObservationView>;
export type FactWire = Wire<CrmInvoiceStatusFactView>;
export type BalanceResultWire = Wire<CrmInvoiceBalanceResult>;
export type FactResultWire = Wire<CrmInvoiceFactResult>;

export const PAYMENT_STATE_VARIANT: Record<StatusWire['dimensions']['payment']['state'], StatusBadgeVariant> = {
    NOT_OBSERVED: 'neutral',
    UNPAID: 'warning',
    PARTIAL: 'info',
    PAID: 'success',
};

/** The balance corrections finance may name, and the fact kinds it may record (a retraction is offered on a fact). */
export const BALANCE_CORRECTION_VALUES = ['ENTERED_IN_ERROR', 'WRONG_AMOUNT', 'WRONG_DATE', 'OTHER'] as const;
export type BalanceCorrectionValue = (typeof BALANCE_CORRECTION_VALUES)[number];
export const RECORDABLE_FACT_KINDS = ['DELIVERED', 'VOIDED', 'DISPUTE_OPENED', 'DISPUTE_CLOSED'] as const;
export type RecordableFactKind = (typeof RECORDABLE_FACT_KINDS)[number];

/** The codes a fact kind takes: the server's own list. */
export function factCodeOptions(kind: CrmInvoiceFactKind | null): readonly string[] {
    return kind ? CRM_INVOICE_FACT_CODES[kind] : [];
}

/** The effective invoice reference of an entry, the one its standing is about. */
export function effectiveLinkOf(links: readonly LinkWire[]): LinkWire | null {
    return links.find((l) => l.state === 'EFFECTIVE') ?? null;
}

function factFactsOf(f: FactWire): InvoiceStatusFactFacts {
    return {
        id: f.id,
        linkId: f.linkId,
        factKind: f.kind,
        factCode: f.code,
        occurredAt: f.occurredAt ? new Date(f.occurredAt) : null,
        recordedAt: new Date(f.recordedAt),
        retractsFactId: f.retractsFactId,
    };
}

function observationFactsOf(o: ObservationWire): InvoiceBalanceObservationFacts {
    return {
        id: o.id,
        linkId: o.linkId,
        observationSource: o.source,
        currency: o.currency,
        amountMinor: o.amountMinor,
        unpaidMinor: o.unpaidMinor,
        sourceTimestamp: o.sourceTimestamp ? new Date(o.sourceTimestamp) : null,
        observedAt: new Date(o.observedAt),
        correctsObservationId: o.correctsObservationId,
    };
}

/**
 * The fact kinds finance may record now, by the rules the server applies
 * (`factRefusal`): a delivery always, a void unless one stands, a dispute
 * opened unless one is open, and closed only while one is.
 */
export function recordableFactKinds(facts: readonly FactWire[], linkId: string): RecordableFactKind[] {
    const read = facts.map(factFactsOf);
    return RECORDABLE_FACT_KINDS.filter((kind) => factRefusal(read, linkId, kind, null) === null);
}

/** The facts finance may retract now: live facts of the invoice, and of its dispute facts only the last. */
export function retractableFactIds(facts: readonly FactWire[], linkId: string): Set<string> {
    const read = facts.map(factFactsOf);
    return new Set(read.filter((f) => factRefusal(read, linkId, 'RETRACTED', f.id) === null).map((f) => f.id));
}

/** The balance checks finance may correct now: its own checks on the invoice that still count. */
export function correctableObservationIds(observations: readonly ObservationWire[], linkId: string): Set<string> {
    const live = liveObservations(observations.map(observationFactsOf), linkId);
    return new Set(live.filter((o) => o.observationSource === 'FINANCE_CHECK').map((o) => o.id));
}

/**
 * The time a balance check states, from the day finance's books were read
 * for: the end of that day (UTC, as `formatDate` shows it), never later than
 * now, because the server refuses a time to come.
 */
export function balanceAsOfOf(day: string, now: number = Date.now()): string | null {
    const parsed = parseYMD(day);
    if (!parsed) return null;
    return new Date(Math.min(parsed.getTime() + 24 * 60 * 60 * 1000 - 1, now)).toISOString();
}

/**
 * A balance check as the API takes it, or what is missing. A correction names
 * the check and why; a withdrawal (`ENTERED_IN_ERROR`) states no figures;
 * `OTHER` needs a note.
 */
export function balanceCheckBody(
    draft: { unpaid: string; day: string; correctionCode: BalanceCorrectionValue | null; note: string },
    corrects: string | null,
    commandId: string,
    now: number = Date.now(),
): { ok: true; body: Record<string, unknown> } | { ok: false; missing: 'correction' | 'unpaid' | 'day' | 'note' } {
    const note = draft.note.trim();
    if (corrects && !draft.correctionCode) return { ok: false, missing: 'correction' };
    if (draft.correctionCode === 'OTHER' && !note) return { ok: false, missing: 'note' };
    const correction = corrects && draft.correctionCode ? { correctsObservationId: corrects, correctionCode: draft.correctionCode } : {};
    if (draft.correctionCode === 'ENTERED_IN_ERROR') {
        return { ok: true, body: { ...correction, ...(note ? { note } : {}), commandId } };
    }
    const unpaid = draft.unpaid.trim();
    if (!unpaid) return { ok: false, missing: 'unpaid' };
    const sourceTimestamp = balanceAsOfOf(draft.day, now);
    if (!sourceTimestamp) return { ok: false, missing: 'day' };
    return { ok: true, body: { unpaid, sourceTimestamp, ...correction, ...(note ? { note } : {}), commandId } };
}

/** A fact as the API takes it, or what is missing. A retraction names the fact and takes no time; `OTHER` needs a note. */
export function factBody(
    draft: { kind: CrmInvoiceFactKind | null; code: string | null; day: string; externalReference: string; note: string },
    retracts: string | null,
    commandId: string,
    now: number = Date.now(),
): { ok: true; body: Record<string, unknown> } | { ok: false; missing: 'kind' | 'code' | 'day' | 'note' } {
    const kind = retracts ? 'RETRACTED' : draft.kind;
    if (!kind) return { ok: false, missing: 'kind' };
    if (!draft.code || !factCodeOptions(kind).includes(draft.code)) return { ok: false, missing: 'code' };
    const note = draft.note.trim();
    if (draft.code === 'OTHER' && !note) return { ok: false, missing: 'note' };
    if (retracts) return { ok: true, body: { kind, code: draft.code, retractsFactId: retracts, ...(note ? { note } : {}), commandId } };
    const occurredAt = sourceTimestampOf(draft.day, now);
    if (!occurredAt) return { ok: false, missing: 'day' };
    const externalReference = kind === 'VOIDED' ? draft.externalReference.trim() : '';
    return { ok: true, body: { kind, code: draft.code, occurredAt, ...(externalReference ? { externalReference } : {}), ...(note ? { note } : {}), commandId } };
}
