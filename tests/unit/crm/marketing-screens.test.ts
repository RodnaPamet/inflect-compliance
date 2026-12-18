/**
 * CRM marketing's screens (Inflect Business P09.1b): the pure helpers the hub,
 * a list's page and the segment form decide with. The hub reads the same API
 * path on the server and in the browser; the segment form checks rules as the
 * server does, so the page never sends rules the routes refuse; an audience's
 * counts are shown only when they add up. A campaign's results (P09.3b) list
 * why messages were not sent in the order dispatch asks, say how many sink
 * reports wait, and have a label in both languages for every code the report
 * can carry.
 */
import * as fs from 'fs';
import * as path from 'path';
import { CRM_PURPOSE_KEY } from '@/lib/crm/intake-definition';
import { parseSegmentRules } from '@/lib/crm/marketing-audience';
import {
    audienceReconciles,
    campaignAudiencePath,
    isPurposeKey,
    listAudiencePath,
    campaignDetailPath,
    campaignPagePath,
    campaignPauseCodeOf,
    campaignPreviewPath,
    campaignRecipientsPath,
    campaignReportPath,
    CRM_CAMPAIGN_DELIVERY_REFUSAL_CODES,
    CRM_CAMPAIGN_DELIVERY_SKIP_CODES,
    CRM_CAMPAIGN_OUTCOME_BUCKETS,
    CRM_MARKETING_EVENT_KINDS,
    deliveryProgress,
    frozenAudienceReconciles,
    frozenExclusions,
    headerStepsOf,
    marketingListPath,
    marketingScopeOf,
    marketingViewOf,
    marketingViewsFor,
    newCampaignCommandId,
    pendingEventsOf,
    reportNotSentReasons,
    shortHash,
    sameSegmentRules,
    segmentDraftOf,
    segmentRulePhrases,
    segmentRulesOf,
    segmentsPath,
    shownExclusions,
    subscriptionsPath,
    type AudienceWire,
    type CampaignDetailWire,
    type CampaignReportWire,
} from '@/app/t/[tenantSlug]/(app)/crm/marketing/marketing-ui';

const t = (key: string, values?: Record<string, unknown>) => (values ? `${key}${JSON.stringify(values)}` : key);

describe('the hub location', () => {
    const marketer = { marketer: true, campaignReader: true, suppressionReader: true };
    const approver = { marketer: false, campaignReader: true, suppressionReader: false };
    const salesManager = { marketer: false, campaignReader: false, suppressionReader: true };

    it('offers each reader the views the server lets them read, in the hub\'s order', () => {
        expect(marketingViewsFor(marketer)).toEqual(['lists', 'campaigns', 'suppressions']);
        expect(marketingViewsFor(approver)).toEqual(['campaigns']);
        expect(marketingViewsFor(salesManager)).toEqual(['suppressions']);
        expect(marketingViewsFor({ marketer: false, campaignReader: true, suppressionReader: true })).toEqual(['campaigns', 'suppressions']);
    });

    it('opens a marketer on the view the URL names, lists by default', () => {
        expect(marketingViewOf('campaigns', marketer)).toBe('campaigns');
        expect(marketingViewOf('suppressions', marketer)).toBe('suppressions');
        expect(marketingViewOf(null, marketer)).toBe('lists');
        expect(marketingViewOf('nonsense', marketer)).toBe('lists');
    });

    it('never opens a view the reader may not read: an approver lands on campaigns, a sales manager on the stop list', () => {
        expect(marketingViewOf('lists', approver)).toBe('campaigns');
        expect(marketingViewOf('suppressions', approver)).toBe('campaigns');
        expect(marketingViewOf(undefined, approver)).toBe('campaigns');
        expect(marketingViewOf('lists', salesManager)).toBe('suppressions');
        expect(marketingViewOf('campaigns', salesManager)).toBe('suppressions');
        expect(marketingViewOf(undefined, salesManager)).toBe('suppressions');
    });

    it('reads the scope defensively', () => {
        expect(marketingScopeOf('past')).toBe('past');
        expect(marketingScopeOf('anything')).toBe('current');
        expect(marketingScopeOf(null)).toBe('current');
    });
});

describe('API paths', () => {
    it('asks each view for its scope', () => {
        expect(marketingListPath('lists', 'current')).toBe('/crm/marketing/lists?limit=50');
        expect(marketingListPath('lists', 'past')).toBe('/crm/marketing/lists?limit=50&status=ARCHIVED');
        expect(marketingListPath('campaigns', 'past', 'c1')).toBe('/crm/marketing/campaigns?limit=50&status=ARCHIVED&cursor=c1');
        expect(marketingListPath('suppressions', 'current')).toBe('/crm/marketing/suppressions?limit=50&current=true');
        expect(marketingListPath('suppressions', 'past')).toBe('/crm/marketing/suppressions?limit=50');
    });

    it('names a list, a segment and a campaign in their paths', () => {
        expect(subscriptionsPath('l1', false)).toBe('/crm/marketing/lists/l1/subscriptions?limit=50');
        expect(subscriptionsPath('l1', true, 'c2')).toBe('/crm/marketing/lists/l1/subscriptions?limit=50&status=REMOVED&cursor=c2');
        expect(segmentsPath('l1')).toBe('/crm/marketing/lists/l1/segments');
        expect(segmentsPath('l1', true)).toBe('/crm/marketing/lists/l1/segments?status=ARCHIVED');
        expect(listAudiencePath('l1', null)).toBe('/crm/marketing/lists/l1/audience');
        expect(listAudiencePath('l1', 's1', 'c3')).toBe('/crm/marketing/lists/l1/audience?segmentId=s1&cursor=c3');
        expect(campaignAudiencePath('k1')).toBe('/crm/marketing/campaigns/k1/audience');
        expect(campaignAudiencePath('k1', 'c4')).toBe('/crm/marketing/campaigns/k1/audience?cursor=c4');
    });

    it('names a campaign\'s page and the reads it makes (P09.2b)', () => {
        expect(campaignPagePath('k1')).toBe('crm/marketing/campaigns/k1');
        expect(campaignDetailPath('k1')).toBe('/crm/marketing/campaigns/k1/detail');
        expect(campaignPreviewPath('k1', 'bg')).toBe('/crm/marketing/campaigns/k1/preview?language=bg');
        expect(campaignPreviewPath('k1', 'en', 'r2')).toBe('/crm/marketing/campaigns/k1/preview?language=en&revisionId=r2');
        expect(campaignRecipientsPath('k1')).toBe('/crm/marketing/campaigns/k1/recipients');
        expect(campaignRecipientsPath('k1', 'a/b')).toBe('/crm/marketing/campaigns/k1/recipients?cursor=a%2Fb');
    });
});

describe('segment rules', () => {
    it('round-trips stored rules through the form', () => {
        const rules = { accountStatuses: ['CUSTOMER' as const], languages: ['bg' as const], subscribedFrom: '2026-01-01', subscribedUntil: '2026-06-30' };
        const parsed = segmentRulesOf(segmentDraftOf({ label: 'Customers', rules }));
        expect(parsed).toEqual({ ok: true, rules });
    });

    it('sends nothing for an empty rule, and the server reads every rule it sends', () => {
        const parsed = segmentRulesOf(segmentDraftOf(null));
        expect(parsed).toEqual({ ok: true, rules: {} });
        const full = segmentRulesOf({
            label: 'x',
            accountStatuses: ['INACTIVE', 'PROSPECT'],
            languages: ['en', 'bg'],
            subscribedFrom: '2026-02-01',
            subscribedUntil: '2026-02-28',
        });
        if (!full.ok) throw new Error('expected rules');
        // In the server's own order, whatever order they were ticked in.
        expect(full.rules.accountStatuses).toEqual(['PROSPECT', 'INACTIVE']);
        expect(full.rules.languages).toEqual(['bg', 'en']);
        expect(parseSegmentRules(full.rules)).toEqual(full.rules);
    });

    it('names the field that is wrong', () => {
        const base = { label: 'x', accountStatuses: [], languages: [] };
        expect(segmentRulesOf({ ...base, subscribedFrom: '2026-02-30', subscribedUntil: '' })).toEqual({ ok: false, field: 'subscribedFrom' });
        expect(segmentRulesOf({ ...base, subscribedFrom: '', subscribedUntil: 'soon' })).toEqual({ ok: false, field: 'subscribedUntil' });
        expect(segmentRulesOf({ ...base, subscribedFrom: '2026-03-02', subscribedUntil: '2026-03-01' })).toEqual({ ok: false, field: 'range' });
    });

    it('compares rule sets regardless of order, and unreadable rules never equal anything', () => {
        expect(sameSegmentRules({ languages: ['en', 'bg'] }, { languages: ['bg', 'en'] })).toBe(true);
        expect(sameSegmentRules({ languages: ['bg'] }, { languages: ['bg'], subscribedFrom: '2026-01-01' })).toBe(false);
        expect(sameSegmentRules({}, {})).toBe(true);
        expect(sameSegmentRules(null, {})).toBe(false);
    });

    it('says the rules as words, everybody when there are none, and says when they cannot be read', () => {
        expect(segmentRulePhrases({}, t)).toEqual(['crm.marketing.segments.ruleEverybody']);
        expect(segmentRulePhrases(null, t)).toEqual(['crm.marketing.segments.rulesUnreadable']);
        const phrases = segmentRulePhrases({ accountStatuses: ['CUSTOMER'], subscribedFrom: '2026-01-01', subscribedUntil: '2026-01-31' }, t);
        expect(phrases).toHaveLength(2);
        expect(phrases[0]).toContain('ruleAccountStatuses');
        expect(phrases[1]).toContain('ruleBetween');
        expect(segmentRulePhrases({ subscribedUntil: '2026-01-31' }, t)[0]).toContain('ruleUntil');
    });
});

describe('audience counts', () => {
    const audience = (over: Partial<AudienceWire> = {}): AudienceWire => ({
        listId: 'l1',
        segmentId: null,
        purposeKey: 'newsletter',
        channel: 'EMAIL',
        decidedAt: '2026-12-18T10:00:00.000Z',
        subscriptions: 10,
        outsideSegment: 0,
        candidates: 10,
        eligible: 7,
        excluded: [
            { reason: 'WITHDRAWN_FOR_PURPOSE', count: 1 },
            { reason: 'NO_ADDRESS', count: 0 },
            { reason: 'SUPPRESSED', count: 2 },
        ],
        eligibleByLanguage: { bg: 4, en: 3 },
        page: { rows: [], nextCursor: null },
        ...over,
    }) as AudienceWire;

    it('shows the reasons with people in them, in the order they are asked', () => {
        expect(shownExclusions(audience()).map((e) => e.reason)).toEqual(['SUPPRESSED', 'WITHDRAWN_FOR_PURPOSE']);
    });

    it('reconciles ten rows: seven eligible, three excluded', () => {
        expect(audienceReconciles(audience())).toBe(true);
    });

    it('notices counts that do not add up', () => {
        expect(audienceReconciles(audience({ eligible: 8 }))).toBe(false);
        expect(audienceReconciles(audience({ outsideSegment: 1 }))).toBe(false);
    });
});

describe('purpose codes', () => {
    it('checks a purpose as the server does', () => {
        for (const value of ['newsletter', 'product_news', 'a1', 'n'.repeat(40), 'News', '1news', 'n', 'news-letter', 'n'.repeat(41), '*', '']) {
            expect(isPurposeKey(value)).toBe(CRM_PURPOSE_KEY.test(value));
        }
    });
});

describe('a campaign (P09.2b)', () => {
    type Audience = NonNullable<CampaignDetailWire['audience']>;
    const frozen = (over: Partial<Audience> = {}): Audience =>
        ({
            frozenAt: '2026-12-18T10:00:00.000Z',
            frozenByUserId: 'u1',
            audienceHash: 'a'.repeat(64),
            recipientCount: 10,
            eligibleCount: 7,
            outsideSegmentCount: 0,
            excluded: [
                { reason: 'WITHDRAWN_FOR_PURPOSE', count: 1 },
                { reason: 'NO_ADDRESS', count: 0 },
                { reason: 'SUPPRESSED', count: 2 },
            ],
            eligibleByLanguage: { bg: 4, en: 3 },
            ...over,
        }) as Audience;

    it('reconciles the frozen ten: seven eligible, two suppressed, one withdrawn', () => {
        expect(frozenAudienceReconciles(frozen())).toBe(true);
        expect(frozenExclusions(frozen()).map((e) => e.reason)).toEqual(['SUPPRESSED', 'WITHDRAWN_FOR_PURPOSE']);
    });

    it('notices frozen counts that do not add up', () => {
        expect(frozenAudienceReconciles(frozen({ eligibleCount: 8 }))).toBe(false);
        expect(frozenAudienceReconciles(frozen({ eligibleByLanguage: { bg: 4, en: 4 } }))).toBe(false);
        expect(frozenAudienceReconciles(frozen({ recipientCount: 11 }))).toBe(false);
    });

    it('counts what is left to send, never below zero, and says when more were sent than were eligible', () => {
        expect(deliveryProgress(7, { submitting: 1, accepted: 3, refused: 1, skipped: 1 })).toEqual({ decided: 5, remaining: 1, overCounted: false });
        expect(deliveryProgress(7, { submitting: 0, accepted: 7, refused: 0, skipped: 0 })).toEqual({ decided: 7, remaining: 0, overCounted: false });
        expect(deliveryProgress(7, { submitting: 1, accepted: 7, refused: 0, skipped: 0 })).toEqual({ decided: 7, remaining: 0, overCounted: true });
        expect(deliveryProgress(0, { submitting: 0, accepted: 0, refused: 0, skipped: 0 })).toEqual({ decided: 0, remaining: 0, overCounted: false });
    });

    it('reads why a campaign paused from its latest pause, and nothing it does not know', () => {
        const decision = (kind: string, decisionCode: string | null) => ({ kind, decisionCode }) as CampaignDetailWire['decisions'][number];
        expect(campaignPauseCodeOf([decision('PAUSE', 'WORKSPACE_HELD'), decision('RESUME', null), decision('PAUSE', 'BY_PERSON')])).toBe('WORKSPACE_HELD');
        expect(campaignPauseCodeOf([decision('START', null)])).toBeNull();
        expect(campaignPauseCodeOf([decision('PAUSE', 'SOMETHING_NEW')])).toBeNull();
        expect(campaignPauseCodeOf([])).toBeNull();
    });

    it('offers the step that moves the campaign on as the one primary, and everything else beside it', () => {
        const none: CampaignDetailWire['can'] = {
            revise: false,
            testSend: false,
            editSegment: false,
            freeze: false,
            submit: false,
            withdraw: false,
            approve: false,
            return: false,
            start: false,
            pause: false,
            resume: false,
            cancel: false,
            archive: false,
        };
        expect(headerStepsOf(none)).toEqual({ primary: null, others: [] });
        // An approver reading a submitted campaign: approve leads, return and cancel follow.
        const review = headerStepsOf({ ...none, approve: true, return: true, cancel: true });
        expect(review.primary).toEqual({ kind: 'decide', step: 'APPROVE' });
        expect(review.others).toEqual([
            { kind: 'ask', step: 'RETURN' },
            { kind: 'ask', step: 'CANCEL' },
        ]);
        // A marketer before the freeze: freezing asks first.
        expect(headerStepsOf({ ...none, freeze: true, cancel: true }).primary).toEqual({ kind: 'ask', step: 'FREEZE' });
        // A paused campaign: resume leads, pause is not offered with it.
        expect(headerStepsOf({ ...none, resume: true, cancel: true }).primary).toEqual({ kind: 'decide', step: 'RESUME' });
        // Two forward steps at once: the first leads, the second waits beside it.
        const both = headerStepsOf({ ...none, submit: true, start: true });
        expect(both.primary).toEqual({ kind: 'decide', step: 'SUBMIT' });
        expect(both.others).toEqual([{ kind: 'ask', step: 'START' }]);
    });

    it('mints command ids the API accepts, a new one each time', () => {
        const shape = /^[A-Za-z0-9._:-]{8,200}$/;
        const a = newCampaignCommandId('crm-campaign-revise');
        const b = newCampaignCommandId('crm-campaign-revise');
        const c = newCampaignCommandId('crm-campaign-decide-approve');
        expect(a).not.toBe(b);
        expect([a, b, c].filter((id) => !shape.test(id))).toEqual([]);
    });

    it('shortens a hash for reading and keeps nothing for none', () => {
        expect(shortHash('0123456789abcdef')).toBe('0123456789ab');
        expect(shortHash(null)).toBe('');
        expect(shortHash(undefined)).toBe('');
    });
});

describe('a campaign’s results (P09.3b)', () => {
    const notSentBy = (counts: Partial<Record<CampaignReportWire['notSentBy'][number]['code'], number>>): CampaignReportWire['notSentBy'] =>
        [...CRM_CAMPAIGN_DELIVERY_SKIP_CODES, ...CRM_CAMPAIGN_DELIVERY_REFUSAL_CODES].map((code) => ({ code, count: counts[code] ?? 0 }));

    it('reads the report from its own path', () => {
        expect(campaignReportPath('k-1')).toBe('/crm/marketing/campaigns/k-1/report');
    });

    it('lists why messages were not sent with anybody in them, the sink’s refusals first, then in the order dispatch asks', () => {
        const reasons = reportNotSentReasons({
            notSentBy: notSentBy({ CAMPAIGN_CANCELLED: 2, SUPPRESSED: 1, SUPPRESSED_AT_PROVIDER: 1, RESTRICTED: 3 }),
        });
        expect(reasons).toEqual([
            { code: 'SUPPRESSED_AT_PROVIDER', count: 1 },
            { code: 'RESTRICTED', count: 3 },
            { code: 'SUPPRESSED', count: 1 },
            { code: 'CAMPAIGN_CANCELLED', count: 2 },
        ]);
        expect(reportNotSentReasons({ notSentBy: notSentBy({}) })).toEqual([]);
    });

    it('says how many sink reports wait: none, exactly, or at least the cap', () => {
        const events = (pending: number) => ({ events: { byKind: [], stopped: 0, withdrawn: 0, pending, pendingCap: 1000 } });
        expect(pendingEventsOf(events(0))).toBeNull();
        expect(pendingEventsOf(events(3))).toEqual({ count: 3, atLeast: false });
        expect(pendingEventsOf(events(1000))).toEqual({ count: 1000, atLeast: true });
    });

    it('has a label in English and Bulgarian for every bucket, not-sent code and kind of report', () => {
        const results = (file: string) => {
            const messages = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../messages', file), 'utf-8'));
            return messages.modules.crm.marketing.campaign.results as Record<string, Record<string, unknown>>;
        };
        for (const file of ['en.json', 'bg.json']) {
            const r = results(file);
            const missing = [
                ...CRM_CAMPAIGN_OUTCOME_BUCKETS.filter((b) => typeof r.bucket[b] !== 'string').map((b) => `bucket.${b}`),
                ...[...CRM_CAMPAIGN_DELIVERY_REFUSAL_CODES, ...CRM_CAMPAIGN_DELIVERY_SKIP_CODES]
                    .filter((c) => typeof r.notSentCode[c] !== 'string')
                    .map((c) => `notSentCode.${c}`),
                ...CRM_MARKETING_EVENT_KINDS.filter((k) => typeof r.eventKind[k] !== 'string').map((k) => `eventKind.${k}`),
            ];
            expect({ file, missing }).toEqual({ file, missing: [] });
        }
    });
});
