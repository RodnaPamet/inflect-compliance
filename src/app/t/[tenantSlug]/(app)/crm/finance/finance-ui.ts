/**
 * What the finance queue screens share (Inflect Business P06.3d, P07.1b): the
 * shapes the page hands its client (dates as ISO strings, as the API returns
 * them), each status's badge tone, the list's API paths, and the hold,
 * release, handoff, reference and review bodies as the API takes them.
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
import { parseYMD } from '@/components/ui/date-picker/date-utils';
import type { Wire } from '../quotes/quote-ui';

export type IntentWire = Wire<CrmInvoiceIntentView>;
export type IntentDetailWire = Wire<CrmInvoiceIntentDetail>;
export type LinkWire = Wire<CrmInvoiceLinkView>;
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
export function handoffBody(intentIds: readonly string[], commandId: string): { intentIds: string[]; commandId: string } {
    return { intentIds: [...intentIds], commandId };
}

// ─── Invoice references (P07.1b) ────────────────────────────────────────────

/** A reference's states, the reasons one waits for review, and the reasons a review is decided by: the server's. */
export const LINK_STATE_VALUES = ['EFFECTIVE', 'IN_REVIEW', 'DISMISSED', 'SUPERSEDED'] as const;
export type LinkStateValue = (typeof LINK_STATE_VALUES)[number];
export const REVIEW_REASON_VALUES = ['REFERENCE_DIFFERS', 'REFERENCE_ON_ANOTHER_INTENT'] as const;
export type ReviewReasonValue = (typeof REVIEW_REASON_VALUES)[number];
export const CONFIRM_REASON_VALUES = ['PRIOR_REFERENCE_WRONG', 'DISTINCT_INVOICES', 'OTHER'] as const;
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
 * different invoice), or another reason with a note; a dismissal names any
 * of its own.
 */
export function reviewReasonOptions(decision: ReviewDecisionValue | null, reviewReason: ReviewReasonValue | null): string[] {
    if (decision === 'DISMISS') return [...DISMISS_REASON_VALUES];
    if (decision !== 'CONFIRM') return [];
    const fits = reviewReason === 'REFERENCE_DIFFERS' ? 'PRIOR_REFERENCE_WRONG' : reviewReason === 'REFERENCE_ON_ANOTHER_INTENT' ? 'DISTINCT_INVOICES' : null;
    return fits ? [fits, 'OTHER'] : ['OTHER'];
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
