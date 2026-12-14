/**
 * What the finance queue screens share (Inflect Business P06.3d): the shapes
 * the page hands its client (dates as ISO strings, as the API returns them),
 * each status's badge tone, the list's API paths, and the hold and release
 * bodies as the API takes them.
 *
 * Pure, so the server page, the client island and a rendered test import the
 * same thing.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { CrmInvoiceIntentDetail, CrmInvoiceIntentView } from '@/app-layer/usecases/crm/invoice-intents';
import type { Wire } from '../quotes/quote-ui';

export type IntentWire = Wire<CrmInvoiceIntentView>;
export type IntentDetailWire = Wire<CrmInvoiceIntentDetail>;

/** The server's statuses and hold reasons, spelled out; a unit test holds them to the server's. */
export const INTENT_STATUS_VALUES = ['QUEUED', 'HELD', 'HANDED_OFF', 'LINKED', 'IN_REVIEW'] as const;
export type IntentStatusValue = (typeof INTENT_STATUS_VALUES)[number];
export const INTENT_HOLD_REASON_VALUES = ['PRICE_ERROR', 'TAX_ERROR', 'BUYER_DETAILS', 'DUPLICATE', 'CUSTOMER_CHANGE', 'OTHER'] as const;
export type IntentHoldReasonValue = (typeof INTENT_HOLD_REASON_VALUES)[number];

export const INTENT_STATUS_VARIANT: Record<IntentStatusValue, StatusBadgeVariant> = {
    QUEUED: 'info',
    HELD: 'warning',
    HANDED_OFF: 'neutral',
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
