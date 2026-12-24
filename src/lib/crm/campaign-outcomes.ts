/**
 * What happened to a campaign's messages (Inflect Business P09.3a): the
 * rules a delivery report is counted by, pure so the page and the tests read
 * the same ones.
 *
 * The sink reports events about a message it accepted, possibly twice,
 * possibly late and out of order. A message's outcome is therefore read from
 * the SET of events recorded about it, never from the last one: a hard
 * bounce fails it whatever else was reported; a delivery, a complaint or an
 * unsubscribe (which only a delivered message can give) delivers it; a soft
 * bounce alone leaves it accepted and delayed. Every recipient of the frozen
 * audience lands in exactly one bucket, so the buckets add up to the frozen
 * audience, and a report says whether they do.
 *
 * Nothing here is about one person: the counts are aggregates, and no open
 * or click is ever recorded (individual tracking is off).
 */
import type { CrmAudienceExclusion } from './marketing-audience';
import { CRM_AUDIENCE_EXCLUSIONS } from './marketing-audience';
import {
    CRM_CAMPAIGN_DELIVERY_REFUSAL_CODES,
    CRM_CAMPAIGN_DELIVERY_SKIP_CODES,
    type CrmCampaignDeliveryRefusalCode,
    type CrmCampaignDeliverySkipCode,
    type CrmCampaignDeliveryStatusValue,
} from './campaign-delivery';

/** What the sink reports about a message. Never an open or a click. */
export const CRM_MARKETING_EVENT_KINDS = ['DELIVERED', 'SOFT_BOUNCE', 'HARD_BOUNCE', 'COMPLAINT', 'UNSUBSCRIBED'] as const;
export type CrmMarketingEventKindValue = (typeof CRM_MARKETING_EVENT_KINDS)[number];

/**
 * What CRM did about an event (CHECK `CrmCampaignDeliveryEvent_shape`): a
 * delivery or a delay is RECORDED; a hard bounce or a complaint STOPPED the
 * address, found it ALREADY_STOPPED, or found it LIFTED_SINCE (a person
 * lifted a stop after the event happened); an unsubscribe WITHDREW consent
 * for the message's purpose, or found it ALREADY_WITHDRAWN (GRANTED_SINCE is
 * read from older rows only: a later grant no longer outranks an
 * unsubscribe); an event about a test send changes nothing.
 */
export const CRM_DELIVERY_EVENT_EFFECTS = [
    'RECORDED',
    'TEST_SEND',
    'STOPPED',
    'ALREADY_STOPPED',
    'LIFTED_SINCE',
    'WITHDRAWN',
    'ALREADY_WITHDRAWN',
    'GRANTED_SINCE',
] as const;
export type CrmDeliveryEventEffect = (typeof CRM_DELIVERY_EVENT_EFFECTS)[number];

/** Which kinds of event were recorded about one message. */
export interface CrmDeliveryEventFlags {
    delivered: boolean;
    softBounce: boolean;
    hardBounce: boolean;
    complaint: boolean;
    unsubscribed: boolean;
}

export const NO_DELIVERY_EVENTS: CrmDeliveryEventFlags = {
    delivered: false,
    softBounce: false,
    hardBounce: false,
    complaint: false,
    unsubscribed: false,
};

/**
 * One delivery's outcome: still SENDING (claimed, the sink not yet asked),
 * AWAITING_RESULT (accepted, nothing final reported), DELIVERED, FAILED (a
 * hard bounce), or NOT_SENT (skipped by CRM or refused by the sink).
 */
export type CrmDeliveryOutcome = 'SENDING' | 'AWAITING_RESULT' | 'DELIVERED' | 'FAILED' | 'NOT_SENT';

export function deliveryOutcomeOf(status: CrmCampaignDeliveryStatusValue, events: CrmDeliveryEventFlags): CrmDeliveryOutcome {
    if (status === 'SUBMITTING') return 'SENDING';
    if (status !== 'ACCEPTED') return 'NOT_SENT';
    if (events.hardBounce) return 'FAILED';
    if (events.delivered || events.complaint || events.unsubscribed) return 'DELIVERED';
    return 'AWAITING_RESULT';
}

/** The disjoint buckets every recipient of a frozen audience falls in. */
export interface CrmCampaignOutcomeBuckets {
    /** Decided out at the freeze. */
    excluded: number;
    /** Eligible, not yet claimed. */
    queued: number;
    sending: number;
    awaitingResult: number;
    delivered: number;
    failed: number;
    notSent: number;
}

export const CRM_CAMPAIGN_OUTCOME_BUCKETS = ['excluded', 'queued', 'sending', 'awaitingResult', 'delivered', 'failed', 'notSent'] as const;

export function emptyOutcomeBuckets(): CrmCampaignOutcomeBuckets {
    return { excluded: 0, queued: 0, sending: 0, awaitingResult: 0, delivered: 0, failed: 0, notSent: 0 };
}

/**
 * Whether the buckets account for the frozen audience, recipient for
 * recipient. An empty audience accounts for nothing, so it never reconciles.
 */
export function outcomeBucketsReconcile(frozen: number, buckets: CrmCampaignOutcomeBuckets): boolean {
    const total = CRM_CAMPAIGN_OUTCOME_BUCKETS.reduce((n, k) => n + buckets[k], 0);
    return frozen > 0 && total === frozen;
}

/** One group of a campaign's deliveries, as the report reads them. */
export interface CrmDeliveryGroup {
    status: CrmCampaignDeliveryStatusValue;
    outcomeCode: string | null;
    events: CrmDeliveryEventFlags;
    count: number;
}

export interface CrmCampaignOutcomeTally {
    buckets: CrmCampaignOutcomeBuckets;
    /** Every message the sink accepted: awaiting a result, delivered or failed. */
    accepted: number;
    /** Why messages were not sent, by code; every code is listed, zero included. */
    notSentBy: Array<{ code: CrmCampaignDeliverySkipCode | CrmCampaignDeliveryRefusalCode; count: number }>;
    /** Accepted messages the sink reported delayed and nothing final since. */
    delayed: number;
    /** Delivered messages whose recipient complained, or unsubscribed. */
    complaints: number;
    unsubscribes: number;
}

const NOT_SENT_CODES = [...CRM_CAMPAIGN_DELIVERY_SKIP_CODES, ...CRM_CAMPAIGN_DELIVERY_REFUSAL_CODES] as const;

/**
 * Count a campaign's recipients into the buckets: the frozen decisions, the
 * eligible recipients with no delivery yet, and each delivery by its outcome.
 */
export function tallyCampaignOutcomes(input: {
    excludedBy: ReadonlyArray<{ reason: CrmAudienceExclusion; count: number }>;
    eligible: number;
    deliveries: readonly CrmDeliveryGroup[];
}): CrmCampaignOutcomeTally {
    const buckets = emptyOutcomeBuckets();
    buckets.excluded = input.excludedBy.reduce((n, e) => n + e.count, 0);
    const notSent = new Map<string, number>();
    let claimed = 0;
    let delayed = 0;
    let complaints = 0;
    let unsubscribes = 0;
    for (const group of input.deliveries) {
        claimed += group.count;
        const outcome = deliveryOutcomeOf(group.status, group.events);
        if (outcome === 'SENDING') buckets.sending += group.count;
        else if (outcome === 'AWAITING_RESULT') {
            buckets.awaitingResult += group.count;
            if (group.events.softBounce) delayed += group.count;
        } else if (outcome === 'DELIVERED') {
            buckets.delivered += group.count;
            if (group.events.complaint) complaints += group.count;
            if (group.events.unsubscribed) unsubscribes += group.count;
        } else if (outcome === 'FAILED') buckets.failed += group.count;
        else {
            buckets.notSent += group.count;
            const code = group.outcomeCode ?? 'UNKNOWN';
            notSent.set(code, (notSent.get(code) ?? 0) + group.count);
        }
    }
    buckets.queued = Math.max(0, input.eligible - claimed);
    return {
        buckets,
        accepted: buckets.awaitingResult + buckets.delivered + buckets.failed,
        notSentBy: NOT_SENT_CODES.map((code) => ({ code, count: notSent.get(code) ?? 0 })),
        delayed,
        complaints,
        unsubscribes,
    };
}

/** Every exclusion reason, zero included, from a decision's counts. */
export function excludedByReason(counts: ReadonlyMap<string, number>): Array<{ reason: CrmAudienceExclusion; count: number }> {
    return CRM_AUDIENCE_EXCLUSIONS.map((reason) => ({ reason, count: counts.get(reason) ?? 0 }));
}
