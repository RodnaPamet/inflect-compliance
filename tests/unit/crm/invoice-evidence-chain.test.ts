/**
 * The invoice evidence chain's rules (roadmap F5, first gate), on plain rows:
 * every gap code, both thresholds just below and at, the empty population,
 * each read cut at its cap plus one, and a deterministic order.
 */
import {
    CRM_EVIDENCE_CHAIN_READ_CAPS,
    CRM_EVIDENCE_HANDOFF_LINK_DAYS,
    CRM_EVIDENCE_LINK_RECORD_DAYS,
    evidenceChainVerdict,
    recordCandidateLinkIds,
    type CrmEvidenceChainReadName,
    type EvidenceChainAttemptRow,
    type EvidenceChainEventRow,
    type EvidenceChainInput,
    type EvidenceChainIntentRow,
    type EvidenceChainLinkRow,
} from '@/lib/crm/invoice-evidence-chain';
import type { InvoiceBalanceObservationFacts, InvoiceStatusFactFacts } from '@/lib/crm/invoice-status';

const DAY = 86_400_000;
const NOW = new Date('2027-03-01T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);

const intent = (id: string, status: string, over: Partial<EvidenceChainIntentRow> = {}): EvidenceChainIntentRow => ({
    id,
    status,
    quoteNumber: 7,
    revisionNumber: 1,
    issuerLockedAt: null,
    ...over,
});
const handed = (intentId: string, at: Date): EvidenceChainEventRow => ({ intentId, kind: 'HANDED_OFF', createdAt: at });
const link = (id: string, intentId: string, state: string, recordedAt: Date): EvidenceChainLinkRow => ({ id, intentId, state, recordedAt });
const attempt = (id: string, intentId: string, state: EvidenceChainAttemptRow['state'], dispatchedAt: Date): EvidenceChainAttemptRow => ({
    id,
    intentId,
    state,
    dispatchedAt,
});
const observation = (id: string, linkId: string, over: Partial<InvoiceBalanceObservationFacts> = {}): InvoiceBalanceObservationFacts => ({
    id,
    linkId,
    observationSource: 'FINANCE_CHECK',
    currency: 'EUR',
    amountMinor: 1000,
    unpaidMinor: 1000,
    sourceTimestamp: ago(DAY),
    observedAt: ago(DAY),
    correctsObservationId: null,
    ...over,
});
const fact = (id: string, linkId: string, over: Partial<InvoiceStatusFactFacts> = {}): InvoiceStatusFactFacts => ({
    id,
    linkId,
    factKind: 'DELIVERED',
    factCode: 'EMAIL',
    occurredAt: ago(DAY),
    recordedAt: ago(DAY),
    retractsFactId: null,
    ...over,
});

const read = <T,>(rows: T[], cut = false) => ({ rows, cut });

function input(over: Partial<Omit<EvidenceChainInput, 'intents' | 'events' | 'links' | 'attempts' | 'observations' | 'facts'>> & {
    intents?: EvidenceChainIntentRow[];
    events?: EvidenceChainEventRow[];
    links?: EvidenceChainLinkRow[];
    attempts?: EvidenceChainAttemptRow[];
    observations?: InvoiceBalanceObservationFacts[];
    facts?: InvoiceStatusFactFacts[];
} = {}): EvidenceChainInput {
    return {
        now: over.now ?? NOW,
        caps: over.caps ?? { ...CRM_EVIDENCE_CHAIN_READ_CAPS },
        graceMs: over.graceMs ?? 120_000,
        intents: read(over.intents ?? []),
        events: read(over.events ?? []),
        links: read(over.links ?? []),
        attempts: read(over.attempts ?? []),
        observations: read(over.observations ?? []),
        facts: read(over.facts ?? []),
    };
}

function codes(v: ReturnType<typeof evidenceChainVerdict>): string[] {
    if (v.status !== 'COMPLETE') throw new Error(`expected COMPLETE, got ${v.status}`);
    return v.gaps.map((g) => `${g.intentId}:${g.code}`);
}

describe('the population', () => {
    it('is NOT_ASSESSED when nothing is in the chain, never "no gaps"', () => {
        expect(evidenceChainVerdict(input())).toEqual({ status: 'NOT_ASSESSED', now: NOW.toISOString(), reason: 'NO_INTENTS_IN_CHAIN' });
    });

    it('leaves out QUEUED and HELD entries, so a queue of them alone is NOT_ASSESSED', () => {
        const v = evidenceChainVerdict(input({ intents: [intent('q', 'QUEUED'), intent('h', 'HELD')] }));
        expect(v.status).toBe('NOT_ASSESSED');
    });

    it('counts every entry in the chain, gaps or not', () => {
        const v = evidenceChainVerdict(input({
            intents: [intent('a', 'HANDED_OFF'), intent('b', 'LINKED'), intent('c', 'ISSUING'), intent('d', 'IN_REVIEW'), intent('q', 'QUEUED')],
            events: [handed('a', ago(DAY))],
            links: [link('lb', 'b', 'EFFECTIVE', ago(DAY))],
        }));
        expect(v).toMatchObject({ status: 'COMPLETE', assessed: 4, gaps: [] });
    });
});

describe('HANDED_OFF_NO_LINK', () => {
    const threshold = CRM_EVIDENCE_HANDOFF_LINK_DAYS * DAY;

    it('is not a gap one millisecond before the threshold, and is one at it', () => {
        expect(codes(evidenceChainVerdict(input({ intents: [intent('a', 'HANDED_OFF')], events: [handed('a', ago(threshold - 1))] })))).toEqual([]);
        const at = evidenceChainVerdict(input({ intents: [intent('a', 'HANDED_OFF')], events: [handed('a', ago(threshold))] }));
        expect(codes(at)).toEqual(['a:HANDED_OFF_NO_LINK']);
        expect(at.status === 'COMPLETE' && at.gaps[0]).toMatchObject({ ageDays: CRM_EVIDENCE_HANDOFF_LINK_DAYS, since: ago(threshold).toISOString() });
    });

    it('measures from the HANDED_OFF event, not from when the issuer was fixed', () => {
        const v = evidenceChainVerdict(input({
            intents: [intent('a', 'HANDED_OFF', { issuerLockedAt: ago(30 * DAY) })],
            events: [handed('a', ago(DAY))],
        }));
        expect(codes(v)).toEqual([]);
    });

    it('falls back to when the issuer was fixed only when no handoff step was read', () => {
        const v = evidenceChainVerdict(input({ intents: [intent('a', 'HANDED_OFF', { issuerLockedAt: ago(30 * DAY) })] }));
        expect(codes(v)).toEqual(['a:HANDED_OFF_NO_LINK']);
    });

    it('is not raised for an entry that already carries an effective reference', () => {
        const v = evidenceChainVerdict(input({
            intents: [intent('a', 'HANDED_OFF')],
            events: [handed('a', ago(30 * DAY))],
            links: [link('l', 'a', 'EFFECTIVE', ago(29 * DAY))],
        }));
        expect(codes(v)).toEqual([]);
    });
});

describe('LINKED_NO_RECORD', () => {
    const threshold = CRM_EVIDENCE_LINK_RECORD_DAYS * DAY;

    it('is not a gap one millisecond before the threshold, and is one at it', () => {
        const before = input({ intents: [intent('b', 'LINKED')], links: [link('l', 'b', 'EFFECTIVE', ago(threshold - 1))] });
        expect(codes(evidenceChainVerdict(before))).toEqual([]);
        const at = input({ intents: [intent('b', 'LINKED')], links: [link('l', 'b', 'EFFECTIVE', ago(threshold))] });
        expect(codes(evidenceChainVerdict(at))).toEqual(['b:LINKED_NO_RECORD']);
    });

    it('is closed by one live balance observation, or one live status fact', () => {
        const base = { intents: [intent('b', 'LINKED')], links: [link('l', 'b', 'EFFECTIVE', ago(30 * DAY))] };
        expect(codes(evidenceChainVerdict(input({ ...base, observations: [observation('o', 'l')] })))).toEqual([]);
        expect(codes(evidenceChainVerdict(input({ ...base, facts: [fact('f', 'l')] })))).toEqual([]);
    });

    it('is not closed by a withdrawn observation, a retracted fact, or a record on another invoice', () => {
        const base = { intents: [intent('b', 'LINKED')], links: [link('l', 'b', 'EFFECTIVE', ago(30 * DAY))] };
        const withdrawn = [observation('o1', 'l'), observation('o2', 'l', { correctsObservationId: 'o1', amountMinor: null, unpaidMinor: null, sourceTimestamp: null })];
        expect(codes(evidenceChainVerdict(input({ ...base, observations: withdrawn })))).toEqual(['b:LINKED_NO_RECORD']);
        const retracted = [fact('f1', 'l'), fact('f2', 'l', { factKind: 'RETRACTED', factCode: 'ENTERED_IN_ERROR', occurredAt: null, retractsFactId: 'f1' })];
        expect(codes(evidenceChainVerdict(input({ ...base, facts: retracted })))).toEqual(['b:LINKED_NO_RECORD']);
        expect(codes(evidenceChainVerdict(input({ ...base, observations: [observation('o', 'other')], facts: [fact('f', 'other')] })))).toEqual(['b:LINKED_NO_RECORD']);
    });

    it('reads only an EFFECTIVE reference of a LINKED entry', () => {
        expect(recordCandidateLinkIds(
            [intent('b', 'LINKED'), intent('d', 'IN_REVIEW')],
            [link('l1', 'b', 'SUPERSEDED', ago(30 * DAY)), link('l2', 'b', 'EFFECTIVE', ago(30 * DAY)), link('l3', 'd', 'EFFECTIVE', ago(30 * DAY))],
            NOW,
        )).toEqual(['l2']);
    });
});

describe('ATTEMPT_UNRESOLVED', () => {
    it('is a gap at once for an UNKNOWN attempt', () => {
        expect(codes(evidenceChainVerdict(input({ intents: [intent('c', 'ISSUING')], attempts: [attempt('t', 'c', 'UNKNOWN', ago(1000))] }))))
            .toEqual(['c:ATTEMPT_UNRESOLVED']);
    });

    it('takes a DISPATCHING attempt as unresolved only past the grace period', () => {
        const within = input({ intents: [intent('c', 'ISSUING')], attempts: [attempt('t', 'c', 'DISPATCHING', ago(119_999))] });
        expect(codes(evidenceChainVerdict(within))).toEqual([]);
        const past = input({ intents: [intent('c', 'ISSUING')], attempts: [attempt('t', 'c', 'DISPATCHING', ago(120_000))] });
        expect(codes(evidenceChainVerdict(past))).toEqual(['c:ATTEMPT_UNRESOLVED']);
    });

    it('is not raised by a settled attempt', () => {
        for (const state of ['ACCEPTED', 'REFUSED', 'NOT_SENT', 'RESOLVED_LINKED', 'RESOLVED_NOT_ISSUED'] as const) {
            expect(codes(evidenceChainVerdict(input({ intents: [intent('c', 'ISSUING')], attempts: [attempt('t', 'c', state, ago(30 * DAY))] })))).toEqual([]);
        }
    });
});

describe('IN_REVIEW_OPEN', () => {
    it('is a gap however young, aged from the reference put to review', () => {
        const v = evidenceChainVerdict(input({ intents: [intent('d', 'IN_REVIEW')], links: [link('r', 'd', 'IN_REVIEW', ago(1000))] }));
        expect(codes(v)).toEqual(['d:IN_REVIEW_OPEN']);
        expect(v.status === 'COMPLETE' && v.gaps[0].ageDays).toBe(0);
    });
});

describe('completeness', () => {
    const names = Object.keys(CRM_EVIDENCE_CHAIN_READ_CAPS) as CrmEvidenceChainReadName[];

    it.each(names)('a cut %s read is INCOMPLETE, names the read and lists no entry', (name) => {
        const base = input({
            intents: [intent('a', 'HANDED_OFF')],
            events: [handed('a', ago(30 * DAY))],
        });
        const v = evidenceChainVerdict({ ...base, [name]: { ...base[name], cut: true } });
        expect(v).toMatchObject({ status: 'INCOMPLETE', cutReads: [name], gaps: [] });
    });

    it('names every cut read, in the caps order', () => {
        const base = input({ intents: [intent('a', 'HANDED_OFF')] });
        const v = evidenceChainVerdict({ ...base, facts: { rows: [], cut: true }, intents: { rows: base.intents.rows, cut: true } });
        expect(v).toMatchObject({ status: 'INCOMPLETE', cutReads: ['intents', 'facts'] });
    });

    it('is INCOMPLETE even when the cut read leaves an empty population', () => {
        const v = evidenceChainVerdict({ ...input(), intents: { rows: [], cut: true } });
        expect(v.status).toBe('INCOMPLETE');
    });
});

describe('order', () => {
    it('groups by code in the closed order, then oldest first, then by id, whatever the input order', () => {
        const rows = {
            intents: [
                intent('z', 'HANDED_OFF'), intent('y', 'HANDED_OFF'), intent('x', 'LINKED'),
                intent('w', 'ISSUING'), intent('v', 'IN_REVIEW'),
            ],
            events: [handed('z', ago(20 * DAY)), handed('y', ago(20 * DAY))],
            links: [link('lx', 'x', 'EFFECTIVE', ago(9 * DAY)), link('lv', 'v', 'IN_REVIEW', ago(2 * DAY))],
            attempts: [attempt('tw', 'w', 'UNKNOWN', ago(DAY))],
        };
        const forward = evidenceChainVerdict(input(rows));
        const backward = evidenceChainVerdict(input({
            intents: [...rows.intents].reverse(),
            events: [...rows.events].reverse(),
            links: [...rows.links].reverse(),
            attempts: rows.attempts,
        }));
        expect(codes(forward)).toEqual(['w:ATTEMPT_UNRESOLVED', 'v:IN_REVIEW_OPEN', 'y:HANDED_OFF_NO_LINK', 'z:HANDED_OFF_NO_LINK', 'x:LINKED_NO_RECORD']);
        expect(codes(backward)).toEqual(codes(forward));
        expect(forward.status === 'COMPLETE' && forward.counts).toEqual({
            ATTEMPT_UNRESOLVED: 1, IN_REVIEW_OPEN: 1, HANDED_OFF_NO_LINK: 2, LINKED_NO_RECORD: 1,
        });
    });
});
