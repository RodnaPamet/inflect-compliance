/**
 * A campaign delivery's rules (Inflect Business P09.2a2): what a delivery
 * may end as, and the order an eligible recipient is checked again in when
 * dispatch claims them. Pure and browser-safe; the database holds the same
 * codes (CHECK `CrmCampaignDelivery_shape`).
 *
 * A recipient was decided once, when the audience was frozen. Dispatch asks
 * again, in this order, because each can have changed since: the person was
 * made private, their address changed, they were taken off the list, the
 * address was suppressed, or consent was withdrawn. The first answer that
 * says no skips them, with its code; nobody is ever added.
 */
import { consentEligibility, type ConsentFact } from './consent';

export const CRM_CAMPAIGN_DELIVERY_STATUSES = ['SUBMITTING', 'ACCEPTED', 'REFUSED', 'SKIPPED'] as const;
export type CrmCampaignDeliveryStatusValue = (typeof CRM_CAMPAIGN_DELIVERY_STATUSES)[number];

/** Why the sink refused a message: its own record of the address said stop. */
export const CRM_CAMPAIGN_DELIVERY_REFUSAL_CODES = ['SUPPRESSED_AT_PROVIDER', 'WITHDRAWN_AT_PROVIDER'] as const;
export type CrmCampaignDeliveryRefusalCode = (typeof CRM_CAMPAIGN_DELIVERY_REFUSAL_CODES)[number];

/** Why dispatch skipped a recipient, in the order they are asked; a cancellation last. */
export const CRM_CAMPAIGN_DELIVERY_SKIP_CODES = [
    'RESTRICTED',
    'ADDRESS_CHANGED',
    'UNSUBSCRIBED_FROM_LIST',
    'SUPPRESSED',
    'NO_CONSENT_RECORDED',
    'WITHDRAWN_FOR_PURPOSE',
    'WITHDRAWN_FROM_EVERY_PURPOSE',
    'CAMPAIGN_CANCELLED',
] as const;
export type CrmCampaignDeliverySkipCode = (typeof CRM_CAMPAIGN_DELIVERY_SKIP_CODES)[number];

/** What dispatch knows of a recipient now, read under their address's lock. */
export interface CrmDeliveryRecheckFacts {
    /** The person's visibility now, or null when the person is gone. */
    personVisibility: string | null;
    /** The person's address hash now. */
    personEmailHash: string | null;
    /** The address hash the recipient was frozen with. */
    frozenContactHash: string;
    /** The recipient's list subscription status now. */
    subscriptionStatus: string | null;
    /** The latest suppression fact for the address, if any. */
    latestSuppressionKind: 'SUPPRESSED' | 'LIFTED' | null;
    /** The consent fact that decides for the campaign's purpose, if any. */
    decidingConsent: ConsentFact | null;
}

/**
 * Whether a frozen eligible recipient may still be written to, and if not
 * the first reason, in the order of `CRM_CAMPAIGN_DELIVERY_SKIP_CODES`.
 */
export function recheckDelivery(facts: CrmDeliveryRecheckFacts, purposeKey: string): CrmCampaignDeliverySkipCode | null {
    if (facts.personVisibility !== 'TEAM') return 'RESTRICTED';
    if (facts.personEmailHash !== facts.frozenContactHash) return 'ADDRESS_CHANGED';
    if (facts.subscriptionStatus !== 'ACTIVE') return 'UNSUBSCRIBED_FROM_LIST';
    if (facts.latestSuppressionKind === 'SUPPRESSED') return 'SUPPRESSED';
    const eligibility = consentEligibility(facts.decidingConsent ? [facts.decidingConsent] : [], purposeKey);
    if (eligibility.eligible) return null;
    return eligibility.reason as CrmCampaignDeliverySkipCode;
}
