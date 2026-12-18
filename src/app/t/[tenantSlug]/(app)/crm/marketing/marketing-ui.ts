/**
 * What CRM's marketing screens share (Inflect Business P09.1b, P09.2b): the
 * shapes the marketing routes answer, the hub's views and scopes read the same
 * way on the server and in the browser, the API paths each one reads, each
 * status's badge tone, a segment's rules said as words, and a campaign's
 * decisions, frozen audience and deliveries as its page reads them.
 *
 * Pure, so the server pages and the client islands import the same shapes.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { CrmAudienceSummary, CrmAudienceRow } from '@/app-layer/usecases/crm/marketing-audience';
import type { CrmCampaignDetail, CrmCampaignRecipientRow } from '@/app-layer/usecases/crm/campaign-decisions';
import type { CrmMarketingDispatchStateView } from '@/app-layer/usecases/crm/campaign-dispatch';
import type { CrmCampaignView } from '@/app-layer/usecases/crm/marketing-campaigns';
import type { CrmCampaignDeliveryReport } from '@/app-layer/usecases/crm/campaign-outcomes';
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
import type { CrmCampaignLanguage, CrmCampaignMessage } from '@/lib/crm/campaign-template';
import { CRM_CAMPAIGN_DELIVERY_REFUSAL_CODES, CRM_CAMPAIGN_DELIVERY_SKIP_CODES } from '@/lib/crm/campaign-delivery';
import { CRM_CAMPAIGN_OUTCOME_BUCKETS, CRM_MARKETING_EVENT_KINDS } from '@/lib/crm/campaign-outcomes';

export type MarketingListWire = CrmMarketingListView;
export type CampaignWire = CrmCampaignView;
export type SegmentWire = CrmSegmentView;
export type SuppressionWire = CrmSuppressionView;
export type SubscriptionWire = CrmListSubscriptionView;
export type AudienceWire = CrmAudienceSummary;
export type AudienceRowWire = CrmAudienceRow;
export type SubscriptionAddRowWire = CrmSubscriptionAddRow;
export type ConsentedAddWire = { list: MarketingListWire; added: number; skipped: Array<{ reason: CrmConsentedAddSkip; count: number }> };
export type CampaignDetailWire = CrmCampaignDetail;
export type CampaignRecipientWire = CrmCampaignRecipientRow;
export type DispatchHoldWire = CrmMarketingDispatchStateView;
export type CampaignReportWire = CrmCampaignDeliveryReport;
export type CampaignPreviewWire = { revisionId: string; revisionNumber: number; language: CrmCampaignLanguage; message: CrmCampaignMessage };

export {
    CRM_ACCOUNT_STATUSES,
    CRM_AUDIENCE_EXCLUSIONS,
    CRM_CAMPAIGN_DELIVERY_REFUSAL_CODES,
    CRM_CAMPAIGN_DELIVERY_SKIP_CODES,
    CRM_CAMPAIGN_OUTCOME_BUCKETS,
    CRM_MARKETING_EVENT_KINDS,
    CRM_MARKETING_LANGUAGES,
};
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

/** The hub's views: a marketer's lists, the campaigns, and the suppression list. */
export const MARKETING_VIEWS = ['lists', 'campaigns', 'suppressions'] as const;
export type MarketingView = (typeof MARKETING_VIEWS)[number];

/**
 * What a reader may open on the hub, as the server decides it: lists are a
 * marketer's, campaigns a marketer's or an approver's, the suppression list a
 * marketer's or a sales manager's.
 */
export interface MarketingAccess {
    marketer: boolean;
    campaignReader: boolean;
    suppressionReader: boolean;
}

/** The views a reader may open, in the hub's order. */
export function marketingViewsFor(access: MarketingAccess): MarketingView[] {
    return MARKETING_VIEWS.filter((view) =>
        view === 'lists' ? access.marketer : view === 'campaigns' ? access.campaignReader : access.suppressionReader,
    );
}

/**
 * Each view's second switch: the records in use or the archived ones; for
 * suppressions, the stops in force or every fact.
 */
export const MARKETING_SCOPES = ['current', 'past'] as const;
export type MarketingScope = (typeof MARKETING_SCOPES)[number];

/**
 * The view a URL names, among the ones the reader may open; otherwise the
 * first one they may. A sales manager who is neither a marketer nor an
 * approver lands on the suppression list, an approver on the campaigns.
 */
export function marketingViewOf(raw: string | null | undefined, access: MarketingAccess): MarketingView {
    const views = marketingViewsFor(access);
    return (views as readonly string[]).includes(raw ?? '') ? (raw as MarketingView) : (views[0] ?? 'suppressions');
}

export function marketingScopeOf(raw: string | null | undefined): MarketingScope {
    return raw === 'past' ? 'past' : 'current';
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

// ─── A campaign (P09.2b) ────────────────────────────────────────────────

/** The codes a return and a cancellation are given with; a unit test holds them to the server's. */
export const CAMPAIGN_RETURN_CODES = ['CONTENT_CHANGES', 'TEST_SEND_PROBLEM', 'OTHER'] as const;
export const CAMPAIGN_CANCEL_CODES = ['NO_LONGER_NEEDED', 'CONTENT_ERROR', 'AUDIENCE_ERROR', 'OTHER'] as const;
/** Why a campaign paused, as the server records it. */
export const CAMPAIGN_PAUSE_CODES = ['BY_PERSON', 'DISPATCH_STOPPED', 'PROVIDER_UNAVAILABLE', 'WORKSPACE_HELD', 'FORM_NOT_PUBLISHED'] as const;
export const CAMPAIGN_LANGUAGES = ['bg', 'en'] as const;

/** The steps a person takes on a campaign's page, each one decision of the API. */
export const CAMPAIGN_ONE_CLICK_DECISIONS = ['SUBMIT', 'WITHDRAW', 'APPROVE', 'PAUSE', 'RESUME'] as const;
export type CampaignOneClickDecision = (typeof CAMPAIGN_ONE_CLICK_DECISIONS)[number];
/** The steps that ask first: freezing and starting are said in numbers, a return and a cancellation need a code. */
export type CampaignAskedStep = 'FREEZE' | 'START' | 'RETURN' | 'CANCEL';

/** The `can` key each one-click decision is offered by. */
export const CAMPAIGN_DECISION_CAN: Record<CampaignOneClickDecision | 'RETURN' | 'CANCEL' | 'START' | 'ARCHIVE', keyof CampaignDetailWire['can']> = {
    SUBMIT: 'submit',
    WITHDRAW: 'withdraw',
    APPROVE: 'approve',
    PAUSE: 'pause',
    RESUME: 'resume',
    RETURN: 'return',
    CANCEL: 'cancel',
    START: 'start',
    ARCHIVE: 'archive',
};

type CampaignCan = CampaignDetailWire['can'];

/** A step a person takes from the header: one click, or a step that asks first. */
export type HeaderStep = { kind: 'decide'; step: CampaignOneClickDecision } | { kind: 'ask'; step: CampaignAskedStep };

/** The steps that move a campaign on, in the order one is chosen as the primary. */
const CAMPAIGN_FORWARD_STEPS: ReadonlyArray<{ can: keyof CampaignCan; step: HeaderStep }> = [
    { can: 'approve', step: { kind: 'decide', step: 'APPROVE' } },
    { can: 'submit', step: { kind: 'decide', step: 'SUBMIT' } },
    { can: 'freeze', step: { kind: 'ask', step: 'FREEZE' } },
    { can: 'start', step: { kind: 'ask', step: 'START' } },
    { can: 'resume', step: { kind: 'decide', step: 'RESUME' } },
];

/** The other steps, always secondary. */
const CAMPAIGN_OTHER_STEPS: ReadonlyArray<{ can: keyof CampaignCan; step: HeaderStep }> = [
    { can: 'return', step: { kind: 'ask', step: 'RETURN' } },
    { can: 'withdraw', step: { kind: 'decide', step: 'WITHDRAW' } },
    { can: 'pause', step: { kind: 'decide', step: 'PAUSE' } },
    { can: 'cancel', step: { kind: 'ask', step: 'CANCEL' } },
];

/** The steps the person may take now: the primary one, and the rest. */
export function headerStepsOf(can: CampaignCan): { primary: HeaderStep | null; others: HeaderStep[] } {
    const forward = CAMPAIGN_FORWARD_STEPS.filter((f) => can[f.can]).map((f) => f.step);
    return { primary: forward[0] ?? null, others: [...forward.slice(1), ...CAMPAIGN_OTHER_STEPS.filter((o) => can[o.can]).map((o) => o.step)] };
}

/** A campaign's page, under the tenant. */
export function campaignPagePath(campaignId: string): string {
    return `crm/marketing/campaigns/${campaignId}`;
}

/** The API paths a campaign's page reads. */
export function campaignDetailPath(campaignId: string): string {
    return `/crm/marketing/campaigns/${campaignId}/detail`;
}

export function campaignPreviewPath(campaignId: string, language: CrmCampaignLanguage, revisionId?: string): string {
    const params = new URLSearchParams({ language });
    if (revisionId) params.set('revisionId', revisionId);
    return `/crm/marketing/campaigns/${campaignId}/preview?${params.toString()}`;
}

export function campaignRecipientsPath(campaignId: string, cursor?: string): string {
    return `/crm/marketing/campaigns/${campaignId}/recipients${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`;
}

/** What happened to a campaign's messages, once its audience is frozen (P09.3a). */
export function campaignReportPath(campaignId: string): string {
    return `/crm/marketing/campaigns/${campaignId}/report`;
}

export const DISPATCH_HOLD_PATH = '/crm/marketing/dispatch-hold';

/** A fresh command id: one per click, or one per opening of a window that may be sent again. */
export function newCampaignCommandId(prefix: string): string {
    const c = globalThis.crypto;
    if (c && typeof c.randomUUID === 'function') return `${prefix}-${c.randomUUID()}`;
    const bytes = new Uint8Array(16);
    c.getRandomValues(bytes);
    return `${prefix}-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** The frozen audience's people left out, with anybody in them, in the order they are asked. */
export function frozenExclusions(audience: NonNullable<CampaignDetailWire['audience']>): Array<{ reason: string; count: number }> {
    const order = CRM_AUDIENCE_EXCLUSIONS as readonly string[];
    return audience.excluded.filter((e) => e.count > 0).sort((a, b) => order.indexOf(a.reason) - order.indexOf(b.reason));
}

/** Whether a frozen audience's counts add up: every kept person is eligible or counted under one reason. */
export function frozenAudienceReconciles(audience: NonNullable<CampaignDetailWire['audience']>): boolean {
    const excluded = audience.excluded.reduce((sum, e) => sum + e.count, 0);
    return (
        audience.eligibleCount + excluded === audience.recipientCount &&
        audience.eligibleByLanguage.bg + audience.eligibleByLanguage.en === audience.eligibleCount
    );
}

/**
 * How a campaign's sending stands against its frozen audience: what was
 * handed to the sink, what the sink refused, who was left out when it came to
 * them, and who has not been reached yet. Nothing still to send is never a
 * negative number: more deliveries than eligible people is reported as such.
 */
export function deliveryProgress(
    eligibleCount: number,
    deliveries: NonNullable<CampaignDetailWire['deliveries']>,
): { decided: number; remaining: number; overCounted: boolean } {
    const decided = deliveries.accepted + deliveries.refused + deliveries.skipped;
    const started = decided + deliveries.submitting;
    return { decided, remaining: Math.max(0, eligibleCount - started), overCounted: started > eligibleCount };
}

/** A content hash shortened for reading (the whole hash is the record). */
export function shortHash(hash: string | null | undefined): string {
    return hash ? hash.slice(0, 12) : '';
}

/** Why a paused campaign is paused, as its latest pause recorded it; null for a code this page does not know. */
export function campaignPauseCodeOf(decisions: CampaignDetailWire['decisions']): (typeof CAMPAIGN_PAUSE_CODES)[number] | null {
    const latest = decisions.find((d) => d.kind === 'PAUSE');
    const code = latest?.decisionCode ?? null;
    return code && (CAMPAIGN_PAUSE_CODES as readonly string[]).includes(code) ? (code as (typeof CAMPAIGN_PAUSE_CODES)[number]) : null;
}

/**
 * Why messages were not sent, with anybody in them: the sink's refusals
 * first (its own record of the address said stop), then the people left out
 * at sending, in the order dispatch asks.
 */
export function reportNotSentReasons(report: Pick<CampaignReportWire, 'notSentBy'>): CampaignReportWire['notSentBy'] {
    const order: readonly string[] = [...CRM_CAMPAIGN_DELIVERY_REFUSAL_CODES, ...CRM_CAMPAIGN_DELIVERY_SKIP_CODES];
    return report.notSentBy.filter((r) => r.count > 0).sort((a, b) => order.indexOf(a.code) - order.indexOf(b.code));
}

/**
 * The sink's events about a campaign's messages that CRM has not recorded
 * yet, as the page says it: none, an exact number, or "at least" the cap
 * when the count stopped there.
 */
export function pendingEventsOf(report: Pick<CampaignReportWire, 'events'>): { count: number; atLeast: boolean } | null {
    const { pending, pendingCap } = report.events;
    if (pending <= 0) return null;
    return { count: Math.min(pending, pendingCap), atLeast: pending >= pendingCap };
}
