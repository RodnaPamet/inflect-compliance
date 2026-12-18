/**
 * What CRM's marketing screens share (Inflect Business P09.1b): the shapes the
 * marketing routes answer, the hub's views and scopes read the same way on the
 * server and in the browser, the API paths each one reads, each status's badge
 * tone, and a segment's rules said as words.
 *
 * Pure, so the server pages and the client islands import the same shapes.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { CrmAudienceSummary, CrmAudienceRow } from '@/app-layer/usecases/crm/marketing-audience';
import type { CrmCampaignView } from '@/app-layer/usecases/crm/marketing-campaigns';
import type {
    CrmConsentedAddSkip,
    CrmListSubscriptionView,
    CrmMarketingListView,
    CrmSubscriptionAddRow,
} from '@/app-layer/usecases/crm/marketing-lists';
import type { CrmSegmentView } from '@/app-layer/usecases/crm/marketing-segments';
import type { CrmSuppressionView } from '@/app-layer/usecases/crm/marketing-suppressions';
import {
    CRM_ACCOUNT_STATUSES,
    CRM_AUDIENCE_EXCLUSIONS,
    CRM_MARKETING_LANGUAGES,
    isCalendarDay,
    type CrmMarketingLanguage,
    type CrmSegmentAccountStatus,
    type CrmSegmentRules,
} from '@/lib/crm/marketing-audience';

export type MarketingListWire = CrmMarketingListView;
export type CampaignWire = CrmCampaignView;
export type SegmentWire = CrmSegmentView;
export type SuppressionWire = CrmSuppressionView;
export type SubscriptionWire = CrmListSubscriptionView;
export type AudienceWire = CrmAudienceSummary;
export type AudienceRowWire = CrmAudienceRow;
export type SubscriptionAddRowWire = CrmSubscriptionAddRow;
export type ConsentedAddWire = { list: MarketingListWire; added: number; skipped: Array<{ reason: CrmConsentedAddSkip; count: number }> };

export { CRM_ACCOUNT_STATUSES, CRM_AUDIENCE_EXCLUSIONS, CRM_MARKETING_LANGUAGES };
export type { CrmMarketingLanguage, CrmSegmentAccountStatus, CrmSegmentRules };

/** The server's values, spelled out; a unit test holds them to the request schemas and the enums. */
export const MARKETING_RECORD_STATUS_VALUES = ['ACTIVE', 'ARCHIVED'] as const;
export const SUBSCRIPTION_STATUS_VALUES = ['ACTIVE', 'REMOVED'] as const;
export const SUBSCRIPTION_SOURCE_VALUES = ['MANUAL', 'CONSENT'] as const;
export const CAMPAIGN_STATUS_VALUES = [
    'DRAFT',
    'READY',
    'PENDING_APPROVAL',
    'APPROVED',
    'SENDING',
    'PAUSED',
    'SENT',
    'CANCELLED',
    'ARCHIVED',
] as const;
export const SUPPRESSION_KIND_VALUES = ['SUPPRESSED', 'LIFTED'] as const;
export const SUPPRESSION_SOURCE_VALUES = ['MANUAL', 'DELIVERY_EVENT', 'PROVIDER_RECORD'] as const;
/** The codes a person records a stop with, and lifts one with; a unit test holds them to the server's. */
export const SUPPRESSION_MANUAL_CODES = ['REQUESTED', 'INVALID_ADDRESS', 'COMPLAINT', 'OTHER'] as const;
export type SuppressionManualCode = (typeof SUPPRESSION_MANUAL_CODES)[number];
export const SUPPRESSION_LIFT_CODES = ['ENTERED_IN_ERROR', 'ADDRESS_VERIFIED', 'OTHER'] as const;
export type SuppressionLiftCode = (typeof SUPPRESSION_LIFT_CODES)[number];

export const CAMPAIGN_STATUS_VARIANT: Record<(typeof CAMPAIGN_STATUS_VALUES)[number], StatusBadgeVariant> = {
    DRAFT: 'info',
    READY: 'info',
    PENDING_APPROVAL: 'warning',
    APPROVED: 'success',
    SENDING: 'success',
    PAUSED: 'warning',
    SENT: 'neutral',
    CANCELLED: 'neutral',
    ARCHIVED: 'neutral',
};

export const RECORD_STATUS_VARIANT: Record<(typeof MARKETING_RECORD_STATUS_VALUES)[number], StatusBadgeVariant> = {
    ACTIVE: 'success',
    ARCHIVED: 'neutral',
};

export const SUPPRESSION_KIND_VARIANT: Record<(typeof SUPPRESSION_KIND_VALUES)[number], StatusBadgeVariant> = {
    SUPPRESSED: 'error',
    LIFTED: 'neutral',
};

// ─── The hub's location ─────────────────────────────────────────────────

/** The hub's views: a marketer's lists and campaigns, and the suppression list. */
export const MARKETING_VIEWS = ['lists', 'campaigns', 'suppressions'] as const;
export type MarketingView = (typeof MARKETING_VIEWS)[number];

/**
 * Each view's second switch: the records in use or the archived ones; for
 * suppressions, the stops in force or every fact.
 */
export const MARKETING_SCOPES = ['current', 'past'] as const;
export type MarketingScope = (typeof MARKETING_SCOPES)[number];

/**
 * The view a URL names, among the ones the reader may open. A person who reads
 * only the suppression list (a sales manager who is not a marketer) always
 * lands on it.
 */
export function marketingViewOf(raw: string | null | undefined, marketer: boolean): MarketingView {
    if (!marketer) return 'suppressions';
    return (MARKETING_VIEWS as readonly string[]).includes(raw ?? '') ? (raw as MarketingView) : 'lists';
}

export function marketingScopeOf(raw: string | null | undefined): MarketingScope {
    return raw === 'past' ? 'past' : 'current';
}

const RECORD_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function marketingRecordIdOf(raw: string | null | undefined): string | null {
    return raw && RECORD_ID.test(raw) ? raw : null;
}

/** Rows per page of every hub list. */
export const MARKETING_PAGE_SIZE = 50;

/** The API path a view reads for its scope (a page after `cursor` when named). */
export function marketingListPath(view: MarketingView, scope: MarketingScope, cursor?: string): string {
    const params = new URLSearchParams({ limit: String(MARKETING_PAGE_SIZE) });
    if (view === 'lists' && scope === 'past') params.set('status', 'ARCHIVED');
    if (view === 'campaigns' && scope === 'past') params.set('status', 'ARCHIVED');
    if (view === 'suppressions' && scope === 'current') params.set('current', 'true');
    if (cursor) params.set('cursor', cursor);
    return `/crm/marketing/${view}?${params.toString()}`;
}

/** A list's members, active or taken off. */
export function subscriptionsPath(listId: string, removed: boolean, cursor?: string): string {
    const params = new URLSearchParams({ limit: String(MARKETING_PAGE_SIZE) });
    if (removed) params.set('status', 'REMOVED');
    if (cursor) params.set('cursor', cursor);
    return `/crm/marketing/lists/${listId}/subscriptions?${params.toString()}`;
}

/** A list's segments, in use or archived. */
export function segmentsPath(listId: string, archived = false): string {
    return `/crm/marketing/lists/${listId}/segments${archived ? '?status=ARCHIVED' : ''}`;
}

/** A list's audience, narrowed by a segment when one is named. */
export function listAudiencePath(listId: string, segmentId: string | null, cursor?: string): string {
    const params = new URLSearchParams();
    if (segmentId) params.set('segmentId', segmentId);
    if (cursor) params.set('cursor', cursor);
    const query = params.toString();
    return `/crm/marketing/lists/${listId}/audience${query ? `?${query}` : ''}`;
}

/** A campaign's audience. */
export function campaignAudiencePath(campaignId: string, cursor?: string): string {
    return `/crm/marketing/campaigns/${campaignId}/audience${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`;
}

// ─── Segments ───────────────────────────────────────────────────────────

/** A segment form's fields, as typed. */
export interface SegmentDraft {
    label: string;
    accountStatuses: CrmSegmentAccountStatus[];
    languages: CrmMarketingLanguage[];
    /** `YYYY-MM-DD` or empty. */
    subscribedFrom: string;
    subscribedUntil: string;
}

export function segmentDraftOf(segment: Pick<SegmentWire, 'label' | 'rules'> | null): SegmentDraft {
    const rules = segment?.rules ?? {};
    return {
        label: segment?.label ?? '',
        accountStatuses: [...(rules.accountStatuses ?? [])],
        languages: [...(rules.languages ?? [])],
        subscribedFrom: rules.subscribedFrom ?? '',
        subscribedUntil: rules.subscribedUntil ?? '',
    };
}

/**
 * The rules a draft asks for, or the field that is wrong. An empty choice is
 * no rule (it keeps everybody), never an empty list, which the server refuses.
 */
export function segmentRulesOf(draft: SegmentDraft): { ok: true; rules: CrmSegmentRules } | { ok: false; field: 'subscribedFrom' | 'subscribedUntil' | 'range' } {
    const rules: CrmSegmentRules = {};
    if (draft.accountStatuses.length > 0) rules.accountStatuses = CRM_ACCOUNT_STATUSES.filter((s) => draft.accountStatuses.includes(s));
    if (draft.languages.length > 0) rules.languages = CRM_MARKETING_LANGUAGES.filter((l) => draft.languages.includes(l));
    if (draft.subscribedFrom) {
        if (!isCalendarDay(draft.subscribedFrom)) return { ok: false, field: 'subscribedFrom' };
        rules.subscribedFrom = draft.subscribedFrom;
    }
    if (draft.subscribedUntil) {
        if (!isCalendarDay(draft.subscribedUntil)) return { ok: false, field: 'subscribedUntil' };
        rules.subscribedUntil = draft.subscribedUntil;
    }
    if (rules.subscribedFrom && rules.subscribedUntil && rules.subscribedFrom > rules.subscribedUntil) return { ok: false, field: 'range' };
    return { ok: true, rules };
}

/** Whether two rule sets ask for the same people (member order aside). */
export function sameSegmentRules(a: CrmSegmentRules | null, b: CrmSegmentRules): boolean {
    if (!a) return false;
    const list = (v: readonly string[] | undefined) => [...(v ?? [])].sort().join(',');
    return (
        list(a.accountStatuses) === list(b.accountStatuses) &&
        list(a.languages) === list(b.languages) &&
        (a.subscribedFrom ?? '') === (b.subscribedFrom ?? '') &&
        (a.subscribedUntil ?? '') === (b.subscribedUntil ?? '')
    );
}

type Translate = (key: string, values?: Record<string, unknown>) => string;

/**
 * A segment's rules as words, one phrase per rule, in a fixed order. No rule
 * is "everybody on the list"; unreadable rules say so, because such a segment
 * is refused by every audience rather than read as everybody.
 */
export function segmentRulePhrases(rules: CrmSegmentRules | null, t: Translate): string[] {
    if (!rules) return [t('crm.marketing.segments.rulesUnreadable')];
    const phrases: string[] = [];
    if (rules.accountStatuses) {
        phrases.push(t('crm.marketing.segments.ruleAccountStatuses', { statuses: rules.accountStatuses.map((s) => t(`crm.marketing.accountStatus.${s}`)).join(', ') }));
    }
    if (rules.languages) {
        phrases.push(t('crm.marketing.segments.ruleLanguages', { languages: rules.languages.map((l) => t(`crm.marketing.language.${l}`)).join(', ') }));
    }
    if (rules.subscribedFrom && rules.subscribedUntil) {
        phrases.push(t('crm.marketing.segments.ruleBetween', { from: rules.subscribedFrom, until: rules.subscribedUntil }));
    } else if (rules.subscribedFrom) {
        phrases.push(t('crm.marketing.segments.ruleFrom', { from: rules.subscribedFrom }));
    } else if (rules.subscribedUntil) {
        phrases.push(t('crm.marketing.segments.ruleUntil', { until: rules.subscribedUntil }));
    }
    return phrases.length > 0 ? phrases : [t('crm.marketing.segments.ruleEverybody')];
}

// ─── Audiences ──────────────────────────────────────────────────────────

/** The exclusions an audience reports with people in them, in the order they are asked. */
export function shownExclusions(audience: Pick<AudienceWire, 'excluded'>): AudienceWire['excluded'] {
    const order = CRM_AUDIENCE_EXCLUSIONS as readonly string[];
    return [...audience.excluded].filter((e) => e.count > 0).sort((a, b) => order.indexOf(a.reason) - order.indexOf(b.reason));
}

/** Whether an audience's counts add up: every decided person is eligible or counted under one reason. */
export function audienceReconciles(audience: Pick<AudienceWire, 'subscriptions' | 'outsideSegment' | 'candidates' | 'eligible' | 'excluded'>): boolean {
    const excluded = audience.excluded.reduce((sum, e) => sum + e.count, 0);
    return audience.eligible + excluded === audience.candidates && audience.candidates + audience.outsideSegment === audience.subscriptions;
}

// ─── Purpose codes ──────────────────────────────────────────────────────

/** The server's purpose-code rule (`CRM_PURPOSE_KEY`), checked before sending so the field says what is wrong. */
const PURPOSE_KEY = /^[a-z][a-z0-9_]{1,39}$/;

export function isPurposeKey(value: string): boolean {
    return PURPOSE_KEY.test(value);
}
