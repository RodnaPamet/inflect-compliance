/**
 * CRM marketing audiences (Inflect Business P09.1). Pure.
 *
 * A campaign's audience is the list's ACTIVE subscriptions that its segment
 * keeps, each decided once, in a fixed order of reasons:
 *
 *   1. RESTRICTED: the person is private. A private record is its owner's
 *      alone, so it is never sent to and never named; it is only counted.
 *   2. NO_ADDRESS: the person has no e-mail address.
 *   3. DUPLICATE_ADDRESS: an earlier subscription (by when it was made, then
 *      its id) holds the same address, so one address is sent to once.
 *   4. SUPPRESSED: the latest suppression fact for the address is a stop.
 *   5. The deciding consent fact for the list's purpose (`consentEligibility`):
 *      none is NO_CONSENT_RECORDED, a withdrawal WITHDRAWN_FOR_PURPOSE or
 *      WITHDRAWN_FROM_EVERY_PURPOSE.
 *
 * Only what passes all five is ELIGIBLE. Anything not known is excluded:
 * being on a list is not consent, and no fact at all is not consent either.
 */
import { consentEligibility, type ConsentFact } from './consent';

export const CRM_MARKETING_LANGUAGES = ['bg', 'en'] as const;
export type CrmMarketingLanguage = (typeof CRM_MARKETING_LANGUAGES)[number];

/** The most subscriptions an audience is decided over; one more is refused. */
export const CRM_AUDIENCE_MAX = 5000;
/** Eligible rows shown per page of an audience. */
export const CRM_AUDIENCE_PAGE_SIZE = 50;

/** Why a suppression stops an address: codes, never prose. */
export const CRM_SUPPRESSION_CODES = ['REQUESTED', 'INVALID_ADDRESS', 'COMPLAINT', 'HARD_BOUNCE', 'OTHER'] as const;
export type CrmSuppressionCode = (typeof CRM_SUPPRESSION_CODES)[number];
/** The codes a person records by hand. A bounce is the delivery events' (P09.3). */
export const CRM_SUPPRESSION_MANUAL_CODES = ['REQUESTED', 'INVALID_ADDRESS', 'COMPLAINT', 'OTHER'] as const;
export type CrmSuppressionManualCode = (typeof CRM_SUPPRESSION_MANUAL_CODES)[number];
/** Why a suppression was lifted. */
export const CRM_SUPPRESSION_LIFT_CODES = ['ENTERED_IN_ERROR', 'ADDRESS_VERIFIED', 'OTHER'] as const;
export type CrmSuppressionLiftCode = (typeof CRM_SUPPRESSION_LIFT_CODES)[number];

/** Every reason an audience row can be excluded, in the order they are asked. */
export const CRM_AUDIENCE_EXCLUSIONS = [
    'RESTRICTED',
    'NO_ADDRESS',
    'DUPLICATE_ADDRESS',
    'SUPPRESSED',
    'NO_CONSENT_RECORDED',
    'WITHDRAWN_FOR_PURPOSE',
    'WITHDRAWN_FROM_EVERY_PURPOSE',
] as const;
export type CrmAudienceExclusion = (typeof CRM_AUDIENCE_EXCLUSIONS)[number];
export type CrmAudienceReason = 'ELIGIBLE' | CrmAudienceExclusion;

export const CRM_ACCOUNT_STATUSES = ['PROSPECT', 'CUSTOMER', 'INACTIVE'] as const;
export type CrmSegmentAccountStatus = (typeof CRM_ACCOUNT_STATUSES)[number];

/**
 * A segment's saved rules. Each one present narrows; an absent one keeps
 * everybody. Dates are whole UTC days, both ends included.
 */
export interface CrmSegmentRules {
    /** Keep a person with at least one team account in one of these statuses. */
    accountStatuses?: CrmSegmentAccountStatus[];
    /** Keep a subscription in one of these languages. */
    languages?: CrmMarketingLanguage[];
    /** Keep a subscription made on or after this day (`YYYY-MM-DD`). */
    subscribedFrom?: string;
    /** Keep a subscription made on or before this day (`YYYY-MM-DD`). */
    subscribedUntil?: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Whether `value` is a real calendar day written `YYYY-MM-DD`. */
export function isCalendarDay(value: unknown): value is string {
    if (typeof value !== 'string' || !DAY.test(value)) return false;
    const at = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === value;
}

function uniqueSubset<T extends string>(value: unknown, allowed: readonly T[]): T[] | null {
    if (!Array.isArray(value) || value.length === 0 || value.length > allowed.length) return null;
    const out: T[] = [];
    for (const v of value) {
        if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v) || out.includes(v as T)) return null;
        out.push(v as T);
    }
    return out;
}

/**
 * Read stored or requested rules strictly: an unknown member, a value of the
 * wrong shape, an empty list or a range that ends before it starts is null,
 * never a narrower or wider reading.
 */
export function parseSegmentRules(value: unknown): CrmSegmentRules | null {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
    const input = value as Record<string, unknown>;
    const rules: CrmSegmentRules = {};
    for (const key of Object.keys(input)) {
        if (key === 'accountStatuses') {
            const v = uniqueSubset(input[key], CRM_ACCOUNT_STATUSES);
            if (!v) return null;
            rules.accountStatuses = v;
        } else if (key === 'languages') {
            const v = uniqueSubset(input[key], CRM_MARKETING_LANGUAGES);
            if (!v) return null;
            rules.languages = v;
        } else if (key === 'subscribedFrom' || key === 'subscribedUntil') {
            if (!isCalendarDay(input[key])) return null;
            rules[key] = input[key] as string;
        } else {
            return null;
        }
    }
    if (rules.subscribedFrom && rules.subscribedUntil && rules.subscribedFrom > rules.subscribedUntil) return null;
    return rules;
}

export interface CrmAudienceCandidate {
    subscriptionId: string;
    personId: string;
    visibility: 'TEAM' | 'PRIVATE';
    /** The person's current address's keyed hash, or null. */
    emailHash: string | null;
    language: string;
    subscribedAt: Date;
    /** The statuses of the person's TEAM accounts. */
    accountStatuses: readonly string[];
}

/** Whether a segment's rules keep a subscription. */
export function segmentKeeps(rules: CrmSegmentRules | null, candidate: CrmAudienceCandidate): boolean {
    if (!rules) return true;
    if (rules.languages && !(rules.languages as readonly string[]).includes(candidate.language)) return false;
    const day = candidate.subscribedAt.toISOString().slice(0, 10);
    if (rules.subscribedFrom && day < rules.subscribedFrom) return false;
    if (rules.subscribedUntil && day > rules.subscribedUntil) return false;
    if (rules.accountStatuses) {
        const wanted = rules.accountStatuses as readonly string[];
        if (!candidate.accountStatuses.some((s) => wanted.includes(s))) return false;
    }
    return true;
}

export interface CrmAudienceFacts {
    /** The deciding consent fact per address hash, for the list's purpose (at most one each). */
    consentByHash: ReadonlyMap<string, ConsentFact>;
    /** The address hashes whose latest suppression fact is a stop. */
    suppressedHashes: ReadonlySet<string>;
}

export interface CrmAudienceDecision {
    candidate: CrmAudienceCandidate;
    reason: CrmAudienceReason;
}

/** The order subscriptions are decided in: when made, then id. */
export function compareCandidates(a: CrmAudienceCandidate, b: CrmAudienceCandidate): number {
    const at = a.subscribedAt.getTime();
    const bt = b.subscribedAt.getTime();
    if (at !== bt) return at - bt;
    return a.subscriptionId < b.subscriptionId ? -1 : a.subscriptionId > b.subscriptionId ? 1 : 0;
}

/** Decide every candidate, in the order above. The input is not reordered in place. */
export function decideAudience(
    candidates: readonly CrmAudienceCandidate[],
    facts: CrmAudienceFacts,
    purposeKey: string,
): CrmAudienceDecision[] {
    const ordered = [...candidates].sort(compareCandidates);
    const seen = new Set<string>();
    return ordered.map((candidate) => {
        if (candidate.visibility !== 'TEAM') return { candidate, reason: 'RESTRICTED' as const };
        const hash = candidate.emailHash;
        if (!hash) return { candidate, reason: 'NO_ADDRESS' as const };
        if (seen.has(hash)) return { candidate, reason: 'DUPLICATE_ADDRESS' as const };
        seen.add(hash);
        if (facts.suppressedHashes.has(hash)) return { candidate, reason: 'SUPPRESSED' as const };
        const fact = facts.consentByHash.get(hash);
        const eligibility = consentEligibility(fact ? [fact] : [], purposeKey);
        if (eligibility.eligible) return { candidate, reason: 'ELIGIBLE' as const };
        return { candidate, reason: eligibility.reason as CrmAudienceExclusion };
    });
}

/** Every exclusion counted, zeros included, in the order they are asked. */
export function countExclusions(decisions: readonly CrmAudienceDecision[]): Array<{ reason: CrmAudienceExclusion; count: number }> {
    const counts = new Map<CrmAudienceExclusion, number>(CRM_AUDIENCE_EXCLUSIONS.map((r) => [r, 0]));
    for (const d of decisions) {
        if (d.reason !== 'ELIGIBLE') counts.set(d.reason, (counts.get(d.reason) ?? 0) + 1);
    }
    return CRM_AUDIENCE_EXCLUSIONS.map((reason) => ({ reason, count: counts.get(reason) ?? 0 }));
}

/**
 * What a reviewer sees of an address: its first character and its domain
 * (`a…@example.com`), never the rest. Null when it is not an address.
 */
export function addressHintOf(address: string | null | undefined): string | null {
    const v = (address ?? '').trim().toLowerCase();
    const at = v.lastIndexOf('@');
    if (at < 1 || at === v.length - 1) return null;
    const hint = `${Array.from(v)[0]}…${v.slice(at)}`;
    return hint.length <= 120 ? hint : null;
}
