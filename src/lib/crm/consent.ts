/**
 * CRM consent eligibility (Inflect Business P03.1b). Pure.
 *
 * Consent is a history per contact point and purpose, never a flag on a
 * person. Whether a contact point may be sent to for a purpose is decided by
 * the LATEST event that applies to it: a grant for that purpose, or a
 * withdrawal from that purpose or from every purpose (`*`). Two events at the
 * same instant: the withdrawal wins. No event at all is not consent.
 *
 * A grant exists only from a form (database CHECK
 * `CrmConsentEvent_grant_evidence`): an import, a seller or a merge can
 * withdraw, never grant, so nothing but the prospect's own new consent can
 * make a withdrawn contact point sendable again.
 */

/** Codes a withdrawal records, never prose. */
export const CRM_CONSENT_WITHDRAWAL_CODES = [
    'PROSPECT_REQUEST',
    'UNSUBSCRIBED',
    'COMPLAINT',
    'UNDELIVERABLE',
    'IMPORTED_OPT_OUT',
    'OTHER',
] as const;
export type CrmConsentWithdrawalCode = (typeof CRM_CONSENT_WITHDRAWAL_CODES)[number];

/** A withdrawal from every purpose at once. */
export const CRM_EVERY_PURPOSE = '*';

export interface ConsentFact {
    id: string;
    purposeKey: string;
    kind: 'GRANTED' | 'WITHDRAWN';
    occurredAt: Date;
    withdrawalCode?: string | null;
}

export type ConsentEligibilityReason =
    | 'GRANTED'
    | 'NO_CONSENT_RECORDED'
    | 'WITHDRAWN_FOR_PURPOSE'
    | 'WITHDRAWN_FROM_EVERY_PURPOSE';

export interface ConsentEligibility {
    eligible: boolean;
    reason: ConsentEligibilityReason;
    /** The event that decided, or null when there is none. */
    decidedBy: ConsentFact | null;
}

function laterThan(a: ConsentFact, b: ConsentFact): boolean {
    const at = a.occurredAt.getTime();
    const bt = b.occurredAt.getTime();
    if (at !== bt) return at > bt;
    // The same instant: a withdrawal outranks a grant.
    if (a.kind !== b.kind) return a.kind === 'WITHDRAWN';
    return a.id > b.id;
}

/** Whether a contact point may be sent to for `purposeKey`, from its history. */
export function consentEligibility(history: readonly ConsentFact[], purposeKey: string): ConsentEligibility {
    let latest: ConsentFact | null = null;
    for (const fact of history) {
        const applies =
            fact.purposeKey === purposeKey || (fact.kind === 'WITHDRAWN' && fact.purposeKey === CRM_EVERY_PURPOSE);
        if (!applies) continue;
        if (!latest || laterThan(fact, latest)) latest = fact;
    }
    if (!latest) return { eligible: false, reason: 'NO_CONSENT_RECORDED', decidedBy: null };
    if (latest.kind === 'GRANTED') return { eligible: true, reason: 'GRANTED', decidedBy: latest };
    return {
        eligible: false,
        reason: latest.purposeKey === CRM_EVERY_PURPOSE ? 'WITHDRAWN_FROM_EVERY_PURPOSE' : 'WITHDRAWN_FOR_PURPOSE',
        decidedBy: latest,
    };
}
