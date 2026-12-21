/**
 * What CRM's inbox screens share (Inflect Business P08.2b): the row shapes a
 * page hands its client and the API returns as JSON (dates as ISO strings),
 * the list's view and mailbox filter read the same way on the server and in
 * the browser, the badge tone of each status, and a command id per reply.
 *
 * Pure, so the server page and the client islands import the same shapes.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';

export type CrmMailVisibilityValue = 'SHARED' | 'PRIVATE';
export type CrmMailThreadStatusValue = 'OPEN' | 'CLOSED';
export type CrmMailPrivateReasonValue = 'AMBIGUOUS_SENDER' | 'PRIVATE_RECORD';

export interface CrmMailThreadRow {
    id: string;
    connectionId: string;
    connectionLabel: string;
    connectionRevoked: boolean;
    subject: string | null;
    visibility: CrmMailVisibilityValue;
    privateReason: CrmMailPrivateReasonValue | null;
    status: CrmMailThreadStatusValue;
    assigneeUserId: string | null;
    account: { id: string; name: string } | null;
    person: { id: string; name: string } | null;
    linkedOutOfSight: boolean;
    linkedAt: string | null;
    linkedByMember: boolean;
    sharedAt: string | null;
    closedAt: string | null;
    firstMessageAt: string;
    lastMessageAt: string;
    lastInboundAt: string | null;
    messageCount: number;
    version: number;
}

export interface CrmMailMessageRow {
    id: string;
    direction: 'INBOUND' | 'OUTBOUND';
    sender: string;
    recipients: string[];
    subject: string | null;
    body: string | null;
    bodyRemovedAt: string | null;
    sentAt: string;
}

export type CrmMailReplyStatusValue =
    | 'QUEUED'
    | 'SENDING'
    | 'SENT'
    | 'FAILED'
    | 'SUPPRESSED'
    | 'CANCELLED'
    | 'UNKNOWN'
    | 'RESOLVED_SENT'
    | 'RESOLVED_NOT_SENT';

/** The server's outcome codes (`CrmMailReplyOutcomeCode`); a unit test holds the two lists equal. */
export const CRM_MAIL_REPLY_OUTCOME_VALUES = [
    'AUTHOR_NOT_ALLOWED',
    'CONNECTION_REVOKED',
    'CONNECTION_PAUSED',
    'SENDING_NOT_GRANTED',
    'PROVIDER_REFUSED',
    'GRANT_REVOKED',
    'PROVIDER_UNAVAILABLE',
    'RECIPIENT_SUPPRESSED',
    'TIMEOUT',
    'UNEXPECTED_ANSWER',
    'STALLED',
    'RESTORE_UNCERTAIN',
] as const;
export type CrmMailReplyOutcomeValue = (typeof CRM_MAIL_REPLY_OUTCOME_VALUES)[number];

export interface CrmMailReplyRow {
    id: string;
    threadId: string;
    status: CrmMailReplyStatusValue;
    outcomeCode: CrmMailReplyOutcomeValue | null;
    recipient: string;
    subject: string;
    body: string | null;
    bodyRemovedAt: string | null;
    authorUserId: string;
    createdAt: string;
    sendingAt: string | null;
    settledAt: string | null;
    deliveryState: 'PENDING' | 'DELIVERED' | 'FAILED' | null;
    deliveryCheckedAt: string | null;
    cancelledByUserId: string | null;
    resolvedByUserId: string | null;
    resolvedAt: string | null;
    version: number;
    can: { cancel: boolean; resolve: boolean };
}

export interface CrmMailThreadCanRow {
    take: boolean;
    assignOthers: boolean;
    link: boolean;
    unlink: boolean;
    close: boolean;
    reopen: boolean;
    share: boolean;
    reply: boolean;
}

/** One conversation as `GET /crm/inbox/threads/:id` returns it. */
export interface CrmMailThreadDetailRow extends CrmMailThreadRow {
    messages: CrmMailMessageRow[];
    messagesTruncated: boolean;
    replies: CrmMailReplyRow[];
    repliesTruncated: boolean;
    can: CrmMailThreadCanRow;
}

export const MAIL_THREAD_STATUS_VARIANT: Record<CrmMailThreadStatusValue, StatusBadgeVariant> = {
    OPEN: 'info',
    CLOSED: 'neutral',
};

export const MAIL_REPLY_STATUS_VARIANT: Record<CrmMailReplyStatusValue, StatusBadgeVariant> = {
    QUEUED: 'info',
    SENDING: 'info',
    SENT: 'success',
    FAILED: 'error',
    SUPPRESSED: 'warning',
    CANCELLED: 'neutral',
    UNKNOWN: 'warning',
    RESOLVED_SENT: 'success',
    RESOLVED_NOT_SENT: 'neutral',
};

const iso = (d: Date | string | null | undefined): string | null => (d == null ? null : typeof d === 'string' ? d : d.toISOString());

/** A conversation row for a client, from the usecase's list item. */
export function mailThreadRowOf(t: {
    id: string;
    connectionId: string;
    connectionLabel: string;
    connectionRevoked: boolean;
    subject: string | null;
    visibility: CrmMailVisibilityValue;
    privateReason: string | null;
    status: CrmMailThreadStatusValue;
    assigneeUserId: string | null;
    account: { id: string; name: string } | null;
    person: { id: string; name: string } | null;
    linkedOutOfSight: boolean;
    linkedAt: Date | string | null;
    linkedByMember: boolean;
    sharedAt: Date | string | null;
    closedAt: Date | string | null;
    firstMessageAt: Date | string;
    lastMessageAt: Date | string;
    lastInboundAt: Date | string | null;
    messageCount: number;
    version: number;
}): CrmMailThreadRow {
    return {
        id: t.id,
        connectionId: t.connectionId,
        connectionLabel: t.connectionLabel,
        connectionRevoked: t.connectionRevoked,
        subject: t.subject,
        visibility: t.visibility,
        privateReason: t.privateReason as CrmMailPrivateReasonValue | null,
        status: t.status,
        assigneeUserId: t.assigneeUserId,
        account: t.account,
        person: t.person,
        linkedOutOfSight: t.linkedOutOfSight,
        linkedAt: iso(t.linkedAt),
        linkedByMember: t.linkedByMember,
        sharedAt: iso(t.sharedAt),
        closedAt: iso(t.closedAt),
        firstMessageAt: iso(t.firstMessageAt)!,
        lastMessageAt: iso(t.lastMessageAt)!,
        lastInboundAt: iso(t.lastInboundAt),
        messageCount: t.messageCount,
        version: t.version,
    };
}

// ─── The list's view and filter ─────────────────────────────────────

/**
 * The inbox's views, in the order the page offers them; the server's
 * `CRM_MAIL_THREAD_VIEWS` holds the same values (a unit test holds the two
 * equal). `review` is offered only to a reviewer of private mail.
 */
export const INBOX_VIEW_VALUES = ['inbox', 'mine', 'unassigned', 'review', 'closed', 'all'] as const;
export type InboxView = (typeof INBOX_VIEW_VALUES)[number];

export interface InboxListQuery {
    view: InboxView;
    /** One mailbox, or every mailbox the reader is on. */
    connectionId: string | null;
}

const RECORD_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Reads a view the URL names; anything else, or review for a reader who is not a reviewer, is the shared inbox. */
export function inboxViewOf(raw: string | null | undefined, reviewer: boolean): InboxView {
    if (!(INBOX_VIEW_VALUES as readonly string[]).includes(raw ?? '')) return 'inbox';
    if (raw === 'review' && !reviewer) return 'inbox';
    return raw as InboxView;
}

/** The views a reader is offered. */
export function inboxViewsFor(reviewer: boolean): readonly InboxView[] {
    return reviewer ? INBOX_VIEW_VALUES : INBOX_VIEW_VALUES.filter((v) => v !== 'review');
}

/** Reads a mailbox the URL names; anything that is not a record id is every mailbox. */
export function inboxConnectionOf(raw: string | null | undefined): string | null {
    return raw && RECORD_ID.test(raw) ? raw : null;
}

export const INBOX_PAGE_SIZE = 50;

/** The API path of one page of the list. */
export function inboxListPath(query: InboxListQuery, cursor?: string | null): string {
    const params = new URLSearchParams({ view: query.view });
    if (query.connectionId) params.set('connectionId', query.connectionId);
    params.set('limit', String(INBOX_PAGE_SIZE));
    if (cursor) params.set('cursor', cursor);
    return `/crm/inbox/threads?${params.toString()}`;
}

/** One command id per opening of the reply box, kept across retries, so a reply sent twice is queued once. */
export function newReplyCommandId(): string {
    const c = globalThis.crypto;
    if (c && typeof c.randomUUID === 'function') return `rp-${c.randomUUID()}`;
    const bytes = new Uint8Array(16);
    c.getRandomValues(bytes);
    return `rp-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}
