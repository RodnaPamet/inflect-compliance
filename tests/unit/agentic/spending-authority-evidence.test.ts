/**
 * One agent's spending authority for a month, as evidence (Agent Pay 3.1): when
 * the month is complete, what the digest binds, and what the text carries.
 *
 * `Evidence.content` is the widest read surface in the product, so the last part
 * is the one a leak would hide in. The fact types keep a wide field out by not
 * having it; the test here feeds the builder rows that carry the forbidden
 * fields anyway, as a loader that selected too much would, and asserts that none
 * reaches the body.
 */
import {
    ARTEFACT_KIND_SPENDING_AUTHORITY_PER_AGENT,
    PER_AGENT_DIGEST_BASIS,
    buildWithdrawalNotice,
    monthlyPeriod,
    perAgentPopulationDigest,
} from '@/lib/agentic/evidence-artefact';
import {
    buildSpendingAuthorityArtefact,
    spendingArtefactCompleteness,
    spendingArtefactEvidenceStatus,
    spendingDigestFacts,
    spendingIncompleteReasons,
    spendingReadWasBounded,
    type SpendingAuthorityFacts,
    type SpendingEnvelopeFact,
} from '@/lib/agentic/spending-authority-evidence';

const PERIOD = monthlyPeriod(new Date('2026-10-14T09:00:00.000Z'));
const AGENT = 'agent-a';

const envelopeFact = (over: Partial<SpendingEnvelopeFact> = {}): SpendingEnvelopeFact => ({
    fact: 'ENVELOPE',
    id: 'env-1',
    rail: 'AGENT_PAY_TOKEN',
    status: 'REVIEWED',
    perTransactionLimitMinor: '5000',
    periodBudgetMinor: '100000',
    budgetPeriod: 'MONTH',
    currency: 'EUR',
    merchantDomainCount: 2,
    merchantCategoryCodeCount: 1,
    expiresAt: '2027-01-01T00:00:00.000Z',
    declaredAt: '2026-09-20T08:00:00.000Z',
    reviewedAt: '2026-09-21T08:00:00.000Z',
    suspensionRequestedAt: null,
    withdrawnAt: null,
    ...over,
});

const month = (over: Partial<SpendingAuthorityFacts> = {}): SpendingAuthorityFacts => ({
    envelopes: [envelopeFact()],
    acts: [],
    findings: [],
    kills: [],
    discovery: { fact: 'DISCOVERY', basis: { state: 'COMPLETE', reasons: [] } },
    bounds: { fact: 'BOUNDS', actsTruncated: false, findingsTruncated: false, killsTruncated: false },
    ...over,
});

const digestOf = (facts: SpendingAuthorityFacts, agentId = AGENT) =>
    perAgentPopulationDigest(
        ARTEFACT_KIND_SPENDING_AUTHORITY_PER_AGENT, PERIOD.start, agentId, spendingDigestFacts(facts), spendingReadWasBounded(facts),
    );
const build = (facts: SpendingAuthorityFacts) =>
    buildSpendingAuthorityArtefact(PERIOD, AGENT, facts, digestOf(facts), PER_AGENT_DIGEST_BASIS);
const statusOf = (facts: SpendingAuthorityFacts) => spendingArtefactEvidenceStatus(spendingArtefactCompleteness(facts));

describe('when a month is complete evidence', () => {
    it('is APPROVED when every limit in force is reviewed and everything was read', () => {
        expect(spendingIncompleteReasons(month())).toEqual([]);
        expect(statusOf(month())).toBe('APPROVED');
        expect(build(month()).title).toBe('Agent spending authority — agent agent-a — 2026-10');
    });

    it('is never complete over no envelope', () => {
        expect(statusOf(month({ envelopes: [] }))).toBe('NEEDS_REVIEW');
    });

    it.each([
        ['a declaration nobody else has reviewed', month({ envelopes: [envelopeFact(), envelopeFact({ id: 'env-2', rail: 'AP4M', status: 'DECLARED', reviewedAt: null })] }), 'Agent Pay for Machines declaration has not been reviewed'],
        ['a suspended limit that was never reviewed', month({ envelopes: [envelopeFact({ status: 'SUSPENDED_REQUESTED', reviewedAt: null, suspensionRequestedAt: '2026-10-02T00:00:00.000Z' })] }), 'Mastercard Agent Pay token declaration has not been reviewed'],
        ['a search for undeclared payment that fell short', month({ discovery: { fact: 'DISCOVERY', basis: { state: 'INCOMPLETE', reasons: [{ code: 'SCANNER_SILENT', scannerAgentId: 'scan-1' }] } } }), 'scanner scan-1 holds a trusted key and sent no scan'],
        ['changes past the read bound', month({ bounds: { fact: 'BOUNDS', actsTruncated: true, findingsTruncated: false, killsTruncated: false } }), 'more changes to spending authority'],
        ['findings past the read bound', month({ bounds: { fact: 'BOUNDS', actsTruncated: false, findingsTruncated: true, killsTruncated: false } }), 'more spending findings'],
        ['kills past the read bound', month({ bounds: { fact: 'BOUNDS', actsTruncated: false, findingsTruncated: false, killsTruncated: true } }), 'more kill events'],
    ])('%s makes it NEEDS_REVIEW, and the body says why', (_what, facts, why) => {
        expect(statusOf(facts)).toBe('NEEDS_REVIEW');
        const body = build(facts);
        expect(body.title).toMatch(/ — INCOMPLETE$/);
        expect(body.content).toMatch(/^Artefact completeness: INCOMPLETE — /m);
        expect(body.content).toContain(why);
    });

    it('is not held back by a search nobody set up, and says that it was NOT ASSESSED', () => {
        const facts = month({
            discovery: { fact: 'DISCOVERY', basis: { state: 'NOT_RUN', reasons: [{ code: 'NO_TRUSTED_SCANNER', scannerAgentId: null }] } },
        });
        expect(statusOf(facts)).toBe('APPROVED');
        expect(build(facts).content).toContain('Search for undeclared payment: NOT ASSESSED — no scanner holds a trusted key');
        expect(build(facts).content).toContain('not evidence that the agent pays only as declared');
    });

    it('is complete evidence of a bad month: an open finding and a kill do not decide the status', () => {
        const facts = month({
            findings: [{ fact: 'FINDING', id: 'f1', about: 'PAYS_WITHOUT_DECLARATION', rail: null, severity: 'HIGH', status: 'OPEN', raisedAt: '2026-10-03T00:00:00.000Z' }],
            kills: [{ fact: 'KILL', id: 'k1', reach: 'THIS_AGENT', ownerDeparted: true, engagedAt: '2026-10-04T00:00:00.000Z', liftedAt: null }],
        });
        expect(statusOf(facts)).toBe('APPROVED');
        const { content } = build(facts);
        expect(content).toContain('raised, open or changed in the period: 1 (open: 1)');
        expect(content).toContain('this agent was stopped, because its accountable owner had left');
    });

    it('a withdrawn limit nobody reviewed asks for no review', () => {
        const facts = month({ envelopes: [envelopeFact({ status: 'WITHDRAWN', reviewedAt: null, withdrawnAt: '2026-10-09T00:00:00.000Z' })] });
        expect(statusOf(facts)).toBe('APPROVED');
        expect(build(facts).content).toContain('(in force: 0, of which awaiting a second person\'s review: 0 · withdrawn in the period: 1)');
    });
});

describe('the digest', () => {
    it('binds the agent, so two agents with the same facts never share one', () => {
        expect(digestOf(month(), 'agent-a')).not.toBe(digestOf(month(), 'agent-b'));
    });

    it('does not depend on the order rows were read in', () => {
        const rows = [envelopeFact(), envelopeFact({ id: 'env-2', rail: 'AP4M' })];
        expect(digestOf(month({ envelopes: rows }))).toBe(digestOf(month({ envelopes: [...rows].reverse() })));
    });

    it.each([
        ['a changed limit', month({ envelopes: [envelopeFact({ periodBudgetMinor: '100001' })] })],
        ['a review', month({ envelopes: [envelopeFact({ reviewedAt: '2026-10-22T08:00:00.000Z' })] })],
        ['an act', month({ acts: [{ fact: 'ACT', id: 'audit-1', envelopeId: 'env-1', act: 'SPENDING_AUTHORITY_REVIEWED', at: '2026-10-05T00:00:00.000Z' }] })],
        ['the basis of the search', month({ discovery: { fact: 'DISCOVERY', basis: { state: 'NOT_RUN', reasons: [{ code: 'NO_CODE_SOURCE', scannerAgentId: null }] } } })],
        ['a bound tripping', month({ bounds: { fact: 'BOUNDS', actsTruncated: true, findingsTruncated: false, killsTruncated: false } })],
    ])('moves on %s, so the body is rewritten', (_what, facts) => {
        expect(digestOf(facts)).not.toBe(digestOf(month()));
    });
});

describe('the body', () => {
    it('states the limits, the scope by count, the review and each change by its audit entry', () => {
        const { content } = build(month({
            acts: [
                { fact: 'ACT', id: 'audit-2', envelopeId: 'env-1', act: 'SPENDING_AUTHORITY_REVIEWED', at: '2026-10-06T00:00:00.000Z' },
                { fact: 'ACT', id: 'audit-1', envelopeId: 'env-1', act: 'SPENDING_AUTHORITY_REDECLARED', at: '2026-10-05T00:00:00.000Z' },
            ],
        }));
        expect(content).toContain('Limits: 5000 per transaction and 100000 per month, in minor units of EUR');
        expect(content).toContain('Merchant scope: 2 merchant hosts and 1 merchant category codes');
        expect(content).toContain('reviewed by a second person 2026-09-21T08:00:00.000Z');
        expect(content.indexOf('audit entry audit-1')).toBeGreaterThan(-1);
        expect(content.indexOf('audit entry audit-1')).toBeLessThan(content.indexOf('audit entry audit-2'));
    });

    it('calls a scope that names no merchant unrestricted, not zero', () => {
        expect(build(month({ envelopes: [envelopeFact({ merchantDomainCount: 0, merchantCategoryCodeCount: 0 })] })).content)
            .toContain('Merchant scope: UNRESTRICTED');
    });

    it('carries nothing a wider read would have brought with it', () => {
        // The rows as the register, the kill switch and the findings register
        // hold them: every field below is stored, and none may be printed.
        const forbidden = {
            tokenRequestorName: 'LEAK-requestor', credentialReference: 'LEAK-token-ref', tokenReference: 'LEAK-token-ref2',
            merchantDomains: ['LEAK-merchant.example'], merchantCategoryCodes: ['LEAK-5411'],
            declaredByUserId: 'LEAK-declarer', reviewedByUserId: 'LEAK-reviewer', humanConsentRef: 'LEAK-consent',
            agentName: 'LEAK-agent-name', reason: 'LEAK-kill-reason', engagedByUserId: 'LEAK-stopper',
            title: 'LEAK-finding-title', description: 'LEAK-finding-text', actorName: 'LEAK-actor',
        };
        const leaky = month({
            envelopes: [{ ...envelopeFact(), ...forbidden } as SpendingEnvelopeFact],
            acts: [{ fact: 'ACT', id: 'audit-1', envelopeId: 'env-1', act: 'SPENDING_AUTHORITY_DECLARED', at: '2026-10-05T00:00:00.000Z', ...forbidden } as never],
            findings: [{ fact: 'FINDING', id: 'f1', about: 'DECLARED_OR_WIDENED_WHILE_ACTIVE', rail: 'OTHER', severity: 'HIGH', status: 'OPEN', raisedAt: '2026-10-03T00:00:00.000Z', ...forbidden } as never],
            kills: [{ fact: 'KILL', id: 'k1', reach: 'WHOLE_WORKSPACE', ownerDeparted: false, engagedAt: '2026-10-04T00:00:00.000Z', liftedAt: null, ...forbidden } as never],
        });
        const body = build(leaky);
        expect(body.content).toContain('REDACTION CONTRACT');
        expect(`${body.title}\n${body.content}`).not.toContain('LEAK-');
    });

    it('counts what it does not list', () => {
        const acts = Array.from({ length: 130 }, (_, i) => ({
            fact: 'ACT' as const, id: `audit-${i}`, envelopeId: 'env-1', act: 'SPENDING_AUTHORITY_NARROWED' as const,
            at: new Date(Date.UTC(2026, 9, 1, 0, i)).toISOString(),
        }));
        const { content } = build(month({ acts }));
        expect(content).toContain('Declarations, reviews and changes in the period: 130');
        expect(content).toContain('(+30 further changes, counted above)');
    });
});

it('a retired agent\'s notice points to its record, because no tenant-wide artefact counts an envelope', () => {
    const at = new Date('2026-10-18T06:30:00.000Z');
    const notice = buildWithdrawalNotice(PERIOD, 'AGENT_RETIRED', at, 'd'.repeat(64), AGENT, ARTEFACT_KIND_SPENDING_AUTHORITY_PER_AGENT);
    expect(notice).toContain('remain on the agent\'s record and the audit log');
    expect(notice).not.toContain('tenant-wide');
});
