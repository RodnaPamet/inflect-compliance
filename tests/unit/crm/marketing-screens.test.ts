/**
 * CRM marketing's screens (Inflect Business P09.1b): the pure helpers the hub,
 * a list's page and the segment form decide with. The hub reads the same API
 * path on the server and in the browser; the segment form checks rules as the
 * server does, so the page never sends rules the routes refuse; an audience's
 * counts are shown only when they add up.
 */
import { CRM_PURPOSE_KEY } from '@/lib/crm/intake-definition';
import { parseSegmentRules } from '@/lib/crm/marketing-audience';
import {
    audienceReconciles,
    campaignAudiencePath,
    isPurposeKey,
    listAudiencePath,
    marketingListPath,
    marketingRecordIdOf,
    marketingScopeOf,
    marketingViewOf,
    sameSegmentRules,
    segmentDraftOf,
    segmentRulePhrases,
    segmentRulesOf,
    segmentsPath,
    shownExclusions,
    subscriptionsPath,
    type AudienceWire,
} from '@/app/t/[tenantSlug]/(app)/crm/marketing/marketing-ui';

const t = (key: string, values?: Record<string, unknown>) => (values ? `${key}${JSON.stringify(values)}` : key);

describe('the hub location', () => {
    it('opens a marketer on the view the URL names, lists by default', () => {
        expect(marketingViewOf('campaigns', true)).toBe('campaigns');
        expect(marketingViewOf('suppressions', true)).toBe('suppressions');
        expect(marketingViewOf(null, true)).toBe('lists');
        expect(marketingViewOf('nonsense', true)).toBe('lists');
    });

    it('always opens somebody who only reads the stop list on it', () => {
        expect(marketingViewOf('lists', false)).toBe('suppressions');
        expect(marketingViewOf('campaigns', false)).toBe('suppressions');
        expect(marketingViewOf(undefined, false)).toBe('suppressions');
    });

    it('reads the scope and a record id defensively', () => {
        expect(marketingScopeOf('past')).toBe('past');
        expect(marketingScopeOf('anything')).toBe('current');
        expect(marketingRecordIdOf('cmp_123-AB')).toBe('cmp_123-AB');
        expect(marketingRecordIdOf('../x')).toBeNull();
        expect(marketingRecordIdOf('')).toBeNull();
        expect(marketingRecordIdOf('a'.repeat(65))).toBeNull();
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
