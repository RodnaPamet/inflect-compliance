/**
 * The rules a campaign's delivery report is counted by (Inflect Business
 * P09.3a): a message's outcome is read from the SET of events recorded about
 * it, in any order, and every recipient of the frozen audience lands in
 * exactly one bucket, so the buckets add up to the frozen audience.
 */
import {
    CRM_CAMPAIGN_OUTCOME_BUCKETS,
    CRM_MARKETING_EVENT_KINDS,
    NO_DELIVERY_EVENTS,
    deliveryOutcomeOf,
    emptyOutcomeBuckets,
    excludedByReason,
    outcomeBucketsReconcile,
    tallyCampaignOutcomes,
    type CrmDeliveryEventFlags,
} from '@/lib/crm/campaign-outcomes';
import { CRM_AUDIENCE_EXCLUSIONS } from '@/lib/crm/marketing-audience';
import { CRM_CAMPAIGN_DELIVERY_REFUSAL_CODES, CRM_CAMPAIGN_DELIVERY_SKIP_CODES } from '@/lib/crm/campaign-delivery';

const flags = (...kinds: Array<keyof CrmDeliveryEventFlags>): CrmDeliveryEventFlags =>
    Object.fromEntries(Object.keys(NO_DELIVERY_EVENTS).map((k) => [k, kinds.includes(k as keyof CrmDeliveryEventFlags)])) as unknown as CrmDeliveryEventFlags;

describe('the events the sink reports', () => {
    it('are a delivery, a delay, a hard bounce, a complaint and an unsubscribe, never an open or a click', () => {
        expect([...CRM_MARKETING_EVENT_KINDS]).toEqual(['DELIVERED', 'SOFT_BOUNCE', 'HARD_BOUNCE', 'COMPLAINT', 'UNSUBSCRIBED']);
    });
});

describe('one delivery’s outcome', () => {
    it('is SENDING while claimed and NOT_SENT when skipped or refused, whatever was reported', () => {
        expect(deliveryOutcomeOf('SUBMITTING', NO_DELIVERY_EVENTS)).toBe('SENDING');
        expect(deliveryOutcomeOf('SKIPPED', flags('delivered'))).toBe('NOT_SENT');
        expect(deliveryOutcomeOf('REFUSED', flags('hardBounce'))).toBe('NOT_SENT');
    });

    it('is AWAITING_RESULT for an accepted message with nothing final, a delay included', () => {
        expect(deliveryOutcomeOf('ACCEPTED', NO_DELIVERY_EVENTS)).toBe('AWAITING_RESULT');
        expect(deliveryOutcomeOf('ACCEPTED', flags('softBounce'))).toBe('AWAITING_RESULT');
    });

    it('is DELIVERED on a delivery, a complaint or an unsubscribe, which only a delivered message gives', () => {
        expect(deliveryOutcomeOf('ACCEPTED', flags('delivered'))).toBe('DELIVERED');
        expect(deliveryOutcomeOf('ACCEPTED', flags('complaint'))).toBe('DELIVERED');
        expect(deliveryOutcomeOf('ACCEPTED', flags('unsubscribed'))).toBe('DELIVERED');
        expect(deliveryOutcomeOf('ACCEPTED', flags('softBounce', 'delivered'))).toBe('DELIVERED');
    });

    it('is FAILED on a hard bounce, whatever else was reported and in whatever order', () => {
        expect(deliveryOutcomeOf('ACCEPTED', flags('hardBounce'))).toBe('FAILED');
        expect(deliveryOutcomeOf('ACCEPTED', flags('delivered', 'hardBounce'))).toBe('FAILED');
        expect(deliveryOutcomeOf('ACCEPTED', flags('softBounce', 'hardBounce', 'complaint'))).toBe('FAILED');
    });
});

describe('the report’s buckets', () => {
    const excludedBy = excludedByReason(new Map([['SUPPRESSED', 2], ['NO_CONSENT_RECORDED', 1]]));

    it('list every exclusion reason, zero included', () => {
        expect(excludedBy.map((e) => e.reason)).toEqual([...CRM_AUDIENCE_EXCLUSIONS]);
        expect(excludedBy.reduce((n, e) => n + e.count, 0)).toBe(3);
    });

    it('count every recipient of the frozen audience once, and add up to it', () => {
        const tally = tallyCampaignOutcomes({
            excludedBy,
            eligible: 7,
            deliveries: [
                { status: 'ACCEPTED', outcomeCode: null, events: flags('delivered'), count: 2 },
                { status: 'ACCEPTED', outcomeCode: null, events: flags('delivered', 'unsubscribed'), count: 1 },
                { status: 'ACCEPTED', outcomeCode: null, events: flags('hardBounce'), count: 1 },
                { status: 'ACCEPTED', outcomeCode: null, events: flags('softBounce'), count: 1 },
                { status: 'SKIPPED', outcomeCode: 'WITHDRAWN_FOR_PURPOSE', events: NO_DELIVERY_EVENTS, count: 1 },
            ],
        });
        expect(tally.buckets).toEqual({ excluded: 3, queued: 1, sending: 0, awaitingResult: 1, delivered: 3, failed: 1, notSent: 1 });
        expect(tally.accepted).toBe(5);
        expect(tally.delayed).toBe(1);
        expect(tally.unsubscribes).toBe(1);
        expect(tally.complaints).toBe(0);
        expect(tally.notSentBy.map((n) => n.code)).toEqual([...CRM_CAMPAIGN_DELIVERY_SKIP_CODES, ...CRM_CAMPAIGN_DELIVERY_REFUSAL_CODES]);
        expect(tally.notSentBy.filter((n) => n.count > 0)).toEqual([{ code: 'WITHDRAWN_FOR_PURPOSE', count: 1 }]);
        expect(outcomeBucketsReconcile(10, tally.buckets)).toBe(true);
        expect(outcomeBucketsReconcile(11, tally.buckets)).toBe(false);
    });

    it('never reconcile an empty audience, even with empty buckets', () => {
        expect(outcomeBucketsReconcile(0, emptyOutcomeBuckets())).toBe(false);
        expect(Object.keys(emptyOutcomeBuckets())).toEqual([...CRM_CAMPAIGN_OUTCOME_BUCKETS]);
    });
});
