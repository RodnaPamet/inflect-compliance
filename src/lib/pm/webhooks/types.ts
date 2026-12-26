/**
 * Webhooks' client-safe shapes and limits (Islestone module A37c; Islestone's
 * `src/lib/webhooks/types.ts`, same licensor; its owner decisions 653 to 658).
 * A signing secret is answered once, when it is made or replaced; a URL's path
 * and query only by the one webhook's own read.
 */

export const WEBHOOK_LIMITS = {
    /** Live (not deleted) webhooks a workspace holds. */
    perWorkspace: 25,
    nameMax: 100,
    urlMax: 2_000,
    /** Events one webhook may choose (the catalogue's size bounds it too). */
    eventsMax: 64,
    /** "Send test" a webhook may make an hour. */
    testsPerHour: 5,
    /** Deliveries one "Send again every failed delivery" sends at most. */
    sendAgainMax: 1_000,
    /** The delivery log's days. */
    logDays: 30,
    /** "Replace secret" keeps the old secret signing this long. */
    previousSecretHours: 24,
    /** A webhook only failing this long, with at least `holdAfterFailures` deliveries, is put on hold. */
    holdAfterDays: 3,
    holdAfterFailures: 20,
    /** Deliveries in flight to one webhook at once; more wait. */
    inFlightPerWebhook: 4,
    /** One attempt's time. */
    attemptTimeoutMs: 10_000,
    /** The response read before it is dropped, never stored. */
    responseReadBytes: 1_024,
} as const;

export type WebhookStatusValue = 'ENABLED' | 'DISABLED';
export type WebhookHoldValue = 'REPEATED_FAILURES' | 'PROJECT_ARCHIVED' | 'URL_REFUSED';
export type WebhookDeliveryStatusValue = 'PENDING' | 'SENDING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED';
export type WebhookDeliveryCauseValue = 'EVENT' | 'AUTOMATION' | 'TEST' | 'SENT_AGAIN';
export type WebhookDeliveryFailureValue =
    | 'URL_REFUSED'
    | 'REDIRECT_REFUSED'
    | 'TIMED_OUT'
    | 'CONNECTION_FAILED'
    | 'HTTP_STATUS'
    | 'ATTEMPTS_EXHAUSTED'
    | 'WEBHOOK_OFF'
    | 'WEBHOOK_HELD'
    | 'WEBHOOK_DELETED';

export interface WebhookData {
    id: string;
    name: string;
    /** The host alone, for the list and the log. */
    urlHost: string;
    /** The URL with its path and query masked. */
    urlMasked: string;
    /** The whole URL: only on the one webhook's own read (the edit form). */
    url?: string;
    eventNames: string[];
    project: { id: string; name: string; keyPrefix: string; isPrivate?: boolean } | null;
    status: WebhookStatusValue;
    heldAt: string | null;
    holdReason: WebhookHoldValue | null;
    /** Events not queued while on hold, since the hold began. */
    heldEventCount: number;
    lastSucceededAt: string | null;
    /** The old secret still signs until then ("Replace secret"). */
    previousSecretEndsAt: string | null;
    version: number;
    createdAt: string;
    updatedAt: string;
}

export interface WebhookListResponse {
    webhooks: WebhookData[];
    limit: number;
}

/** A create or "Replace secret": the secret, shown once. */
export interface WebhookWithSecret {
    webhook: WebhookData;
    signingSecret: string;
}

export interface WebhookDeliveryData {
    id: string;
    webhookId: string;
    /** The `webhook-id` header: the same on every attempt and every "Send again". */
    deliveryKey: string;
    cause: WebhookDeliveryCauseValue;
    eventName: string;
    /** The public event name the payload's `type` carries. */
    type: string;
    entityType: string | null;
    entityId: string | null;
    /** It is about a project the reader does not see: what it was about, and what it carried, is left out (8.4b). */
    unseen: boolean;
    status: WebhookDeliveryStatusValue;
    attemptCount: number;
    nextAttemptAt: string | null;
    failureCode: WebhookDeliveryFailureValue | null;
    httpStatus: number | null;
    sentAgainFromId: string | null;
    occurredAt: string;
    createdAt: string;
    finishedAt: string | null;
    /** "Send again" is offered for it (the server's answer). */
    sendAgain: boolean;
}

export interface WebhookDeliveryAttemptData {
    attemptNumber: number;
    startedAt: string;
    finishedAt: string | null;
    httpStatus: number | null;
    elapsedMs: number | null;
    failureCode: WebhookDeliveryFailureValue | null;
}

export interface WebhookDeliveryDetail extends WebhookDeliveryData {
    attempts: WebhookDeliveryAttemptData[];
    /** The stored payload, as it is sent. */
    payload: unknown;
}

export interface WebhookDeliveryPage {
    items: WebhookDeliveryData[];
    pageInfo: { hasNextPage: boolean; nextCursor: string | null };
}

/** A URL shown with its path and query masked: `https://host/…`. */
export function maskWebhookUrl(raw: string): string {
    try {
        const u = new URL(raw);
        const rest = u.pathname === '/' && !u.search ? '' : '/…';
        return `${u.protocol}//${u.host}${rest}`;
    } catch {
        return '…';
    }
}
