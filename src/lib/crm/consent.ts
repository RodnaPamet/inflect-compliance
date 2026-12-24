/**
 * CRM consent eligibility (Inflect Business P03.1b). Pure.
 *
 * Consent is a history per contact point and purpose, never a flag on a
 * person. Whether a contact point may be sent to for a purpose is decided by
 * the events that apply to it: a grant for that purpose, or a withdrawal from
 * that purpose or from every purpose (`*`). A withdrawal outranks every
 * grant, earlier or later; among withdrawals, and among grants, the latest
 * decides. No event at all is not consent.
 *
 * A grant exists only from a form (database CHECK
 * `CrmConsentEvent_grant_evidence`), and a public form does not show that
 * whoever filled it in holds the address. So a grant may start consent for an
 * address nobody withdrew, and is recorded as evidence for one somebody did,
 * but does not by itself make a withdrawn address sendable again.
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

function outranks(a: ConsentFact, b: ConsentFact): boolean {
    // A withdrawal outranks a grant, whichever came last.
    if (a.kind !== b.kind) return a.kind === 'WITHDRAWN';
    const at = a.occurredAt.getTime();
    const bt = b.occurredAt.getTime();
    if (at !== bt) return at > bt;
    return a.id > b.id;
}

/** Whether a contact point may be sent to for `purposeKey`, from its history. */
export function consentEligibility(history: readonly ConsentFact[], purposeKey: string): ConsentEligibility {
    let deciding: ConsentFact | null = null;
    for (const fact of history) {
        const applies =
            fact.purposeKey === purposeKey || (fact.kind === 'WITHDRAWN' && fact.purposeKey === CRM_EVERY_PURPOSE);
        if (!applies) continue;
        if (!deciding || outranks(fact, deciding)) deciding = fact;
    }
    if (!deciding) return { eligible: false, reason: 'NO_CONSENT_RECORDED', decidedBy: null };
    if (deciding.kind === 'GRANTED') return { eligible: true, reason: 'GRANTED', decidedBy: deciding };
    return {
        eligible: false,
        reason: deciding.purposeKey === CRM_EVERY_PURPOSE ? 'WITHDRAWN_FROM_EVERY_PURPOSE' : 'WITHDRAWN_FOR_PURPOSE',
        decidedBy: deciding,
    };
}
