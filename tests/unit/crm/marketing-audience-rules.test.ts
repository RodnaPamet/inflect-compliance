/**
 * P09.1a — the pure audience rules: how a segment's rules are read, which
 * subscriptions a segment keeps, and why each candidate is in or out of an
 * audience. Unknown eligibility is excluded, never assumed.
 */
import {
    CRM_AUDIENCE_EXCLUSIONS,
    addressHintOf,
    countExclusions,
    decideAudience,
    isCalendarDay,
    parseSegmentRules,
    segmentKeeps,
    type CrmAudienceCandidate,
} from '@/lib/crm/marketing-audience';
import type { ConsentFact } from '@/lib/crm/consent';

function candidate(over: Partial<CrmAudienceCandidate> & { subscriptionId: string }): CrmAudienceCandidate {
    return {
        personId: `p-${over.subscriptionId}`,
        visibility: 'TEAM',
        emailHash: `h-${over.subscriptionId}`,
        language: 'bg',
        subscribedAt: new Date('2026-12-01T10:00:00.000Z'),
        accountStatuses: [],
        ...over,
    };
}

function fact(kind: 'GRANTED' | 'WITHDRAWN', purposeKey: string, at = '2026-11-01T00:00:00.000Z'): ConsentFact {
    return { id: `f-${kind}-${purposeKey}-${at}`, kind, purposeKey, occurredAt: new Date(at) };
}

describe('isCalendarDay', () => {
    it('accepts a real day and refuses impossible or loose ones', () => {
        expect(isCalendarDay('2026-02-28')).toBe(true);
        expect(isCalendarDay('2028-02-29')).toBe(true);
        expect(isCalendarDay('2026-02-29')).toBe(false);
        expect(isCalendarDay('2026-13-01')).toBe(false);
        expect(isCalendarDay('2026-1-01')).toBe(false);
        expect(isCalendarDay('2026-01-01T00:00')).toBe(false);
        expect(isCalendarDay(20260101)).toBe(false);
    });
});

describe('parseSegmentRules', () => {
    it('reads every known rule', () => {
        expect(
            parseSegmentRules({
                accountStatuses: ['CUSTOMER', 'PROSPECT'],
                languages: ['en'],
                subscribedFrom: '2026-01-01',
                subscribedUntil: '2026-12-31',
            }),
        ).toEqual({
            accountStatuses: ['CUSTOMER', 'PROSPECT'],
            languages: ['en'],
            subscribedFrom: '2026-01-01',
            subscribedUntil: '2026-12-31',
        });
        expect(parseSegmentRules({})).toEqual({});
    });

    it('refuses rather than reading wider or narrower', () => {
        expect(parseSegmentRules(null)).toBeNull();
        expect(parseSegmentRules([])).toBeNull();
        expect(parseSegmentRules('CUSTOMER')).toBeNull();
        expect(parseSegmentRules({ country: 'BG' })).toBeNull();
        expect(parseSegmentRules({ languages: [] })).toBeNull();
        expect(parseSegmentRules({ languages: ['bg', 'bg'] })).toBeNull();
        expect(parseSegmentRules({ languages: ['de'] })).toBeNull();
        expect(parseSegmentRules({ accountStatuses: 'CUSTOMER' })).toBeNull();
        expect(parseSegmentRules({ subscribedFrom: '2026-02-30' })).toBeNull();
        expect(parseSegmentRules({ subscribedFrom: '2026-06-02', subscribedUntil: '2026-06-01' })).toBeNull();
    });
});

describe('segmentKeeps', () => {
    const c = candidate({
        subscriptionId: 's1',
        language: 'en',
        subscribedAt: new Date('2026-06-15T23:30:00.000Z'),
        accountStatuses: ['PROSPECT'],
    });

    it('keeps everybody without rules', () => {
        expect(segmentKeeps(null, c)).toBe(true);
        expect(segmentKeeps({}, c)).toBe(true);
    });

    it('narrows by language, day range (both ends included, UTC) and account status', () => {
        expect(segmentKeeps({ languages: ['en'] }, c)).toBe(true);
        expect(segmentKeeps({ languages: ['bg'] }, c)).toBe(false);
        expect(segmentKeeps({ subscribedFrom: '2026-06-15', subscribedUntil: '2026-06-15' }, c)).toBe(true);
        expect(segmentKeeps({ subscribedFrom: '2026-06-16' }, c)).toBe(false);
        expect(segmentKeeps({ subscribedUntil: '2026-06-14' }, c)).toBe(false);
        expect(segmentKeeps({ accountStatuses: ['PROSPECT', 'CUSTOMER'] }, c)).toBe(true);
        expect(segmentKeeps({ accountStatuses: ['CUSTOMER'] }, c)).toBe(false);
        expect(segmentKeeps({ accountStatuses: ['CUSTOMER'] }, { ...c, accountStatuses: [] })).toBe(false);
    });
});

describe('decideAudience', () => {
    const purpose = 'newsletter';

    it('excludes unknown eligibility and names every reason, in the order they are asked', () => {
        const candidates = [
            candidate({ subscriptionId: 'a', emailHash: 'h1' }),
            candidate({ subscriptionId: 'b', emailHash: 'h2' }),
            candidate({ subscriptionId: 'c', emailHash: 'h3' }),
            candidate({ subscriptionId: 'd', emailHash: 'h4' }),
            candidate({ subscriptionId: 'e', emailHash: 'h5' }),
            candidate({ subscriptionId: 'f', emailHash: null }),
            candidate({ subscriptionId: 'g', visibility: 'PRIVATE', emailHash: 'h1' }),
        ];
        const decisions = decideAudience(
            candidates,
            {
                consentByHash: new Map([
                    ['h1', fact('GRANTED', purpose)],
                    ['h3', fact('WITHDRAWN', purpose)],
                    ['h4', fact('WITHDRAWN', '*')],
                    ['h5', fact('GRANTED', purpose)],
                ]),
                suppressedHashes: new Set(['h5']),
            },
            purpose,
        );
        expect(Object.fromEntries(decisions.map((d) => [d.candidate.subscriptionId, d.reason]))).toEqual({
            a: 'ELIGIBLE',
            b: 'NO_CONSENT_RECORDED',
            c: 'WITHDRAWN_FOR_PURPOSE',
            d: 'WITHDRAWN_FROM_EVERY_PURPOSE',
            e: 'SUPPRESSED',
            f: 'NO_ADDRESS',
            g: 'RESTRICTED',
        });
    });

    it('a suppression overrides a grant, and a restricted person is never asked about at all', () => {
        const [only] = decideAudience(
            [candidate({ subscriptionId: 'x', visibility: 'PRIVATE', emailHash: 'hx' })],
            { consentByHash: new Map([['hx', fact('GRANTED', purpose)]]), suppressedHashes: new Set(['hx']) },
            purpose,
        );
        expect(only.reason).toBe('RESTRICTED');
        const [next] = decideAudience(
            [candidate({ subscriptionId: 'y', emailHash: 'hy' })],
            { consentByHash: new Map([['hy', fact('GRANTED', purpose)]]), suppressedHashes: new Set(['hy']) },
            purpose,
        );
        expect(next.reason).toBe('SUPPRESSED');
    });

    it('a grant for another purpose is no grant for this one', () => {
        const [only] = decideAudience(
            [candidate({ subscriptionId: 'z', emailHash: 'hz' })],
            { consentByHash: new Map([['hz', fact('GRANTED', 'events')]]), suppressedHashes: new Set() },
            purpose,
        );
        expect(only.reason).toBe('NO_CONSENT_RECORDED');
    });

    it('one address is counted once: the earliest subscription wins, whatever the input order', () => {
        const later = candidate({ subscriptionId: 'a2', emailHash: 'shared', subscribedAt: new Date('2026-12-02T00:00:00.000Z') });
        const earlier = candidate({ subscriptionId: 'z1', emailHash: 'shared', subscribedAt: new Date('2026-12-01T00:00:00.000Z') });
        const decisions = decideAudience(
            [later, earlier],
            { consentByHash: new Map([['shared', fact('GRANTED', purpose)]]), suppressedHashes: new Set() },
            purpose,
        );
        expect(decisions.map((d) => [d.candidate.subscriptionId, d.reason])).toEqual([
            ['z1', 'ELIGIBLE'],
            ['a2', 'DUPLICATE_ADDRESS'],
        ]);
    });

    it('counts every exclusion, zeros included, and nothing for an eligible row', () => {
        const decisions = decideAudience(
            [candidate({ subscriptionId: 'a', emailHash: null }), candidate({ subscriptionId: 'b', emailHash: 'hb' })],
            { consentByHash: new Map([['hb', fact('GRANTED', purpose)]]), suppressedHashes: new Set() },
            purpose,
        );
        const counts = countExclusions(decisions);
        expect(counts.map((c) => c.reason)).toEqual([...CRM_AUDIENCE_EXCLUSIONS]);
        expect(counts.filter((c) => c.count > 0)).toEqual([{ reason: 'NO_ADDRESS', count: 1 }]);
    });

    it('an empty list decides nothing and excludes nothing', () => {
        const decisions = decideAudience([], { consentByHash: new Map(), suppressedHashes: new Set() }, purpose);
        expect(decisions).toEqual([]);
        expect(countExclusions(decisions).every((c) => c.count === 0)).toBe(true);
    });
});

describe('addressHintOf', () => {
    it('keeps the first character and the domain only', () => {
        expect(addressHintOf(' Ana.Petrova@Example.BG ')).toBe('a…@example.bg');
        expect(addressHintOf('x@y.z')).toBe('x…@y.z');
    });

    it('is null for anything that is not an address', () => {
        expect(addressHintOf(null)).toBeNull();
        expect(addressHintOf('')).toBeNull();
        expect(addressHintOf('@example.com')).toBeNull();
        expect(addressHintOf('ana@')).toBeNull();
        expect(addressHintOf('no-at-sign')).toBeNull();
    });
});
