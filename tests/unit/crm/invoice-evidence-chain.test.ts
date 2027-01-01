/**
 * The invoice evidence chain's rules (roadmap F5, first and second gates), on
 * plain rows: every gap code, each threshold just below and at, the empty
 * population, each read cut at its cap plus one (the reconciliation's alone
 * leaves the other codes listed), the reconciliation of in-flight entries
 * only, the accepted quotes finance never received with the step each waits
 * for, the last thing confirmed about an entry, and a deterministic order.
 */
import {
    acceptedOfferCutoff,
    CRM_EVIDENCE_ACCEPTED_OFFER_DAYS,
    CRM_EVIDENCE_CHAIN_READ_CAPS,
    CRM_EVIDENCE_GAP_CODES,
    CRM_EVIDENCE_NEXT_STEPS,
    CRM_EVIDENCE_OFFERS_MAX,
    CRM_EVIDENCE_HANDOFF_LINK_DAYS,
    CRM_EVIDENCE_ISSUE_RETRY_DAYS,
    CRM_EVIDENCE_LINK_RECORD_DAYS,
    EVIDENCE_RECONCILE_MAX,
    evidenceChainVerdict,
    lastConfirmedState,
    recordLinkCutoff,
    type CrmEvidenceChainReadName,
    type CrmEvidenceChainStatus,
    type EvidenceChainAttemptRow,
    type EvidenceChainErpInvoiceRow,
    type EvidenceChainEventRow,
    type EvidenceChainInput,
    type EvidenceChainIntentRow,
    type EvidenceChainIssuingRow,
    type EvidenceChainLinkRow,
    type EvidenceChainOfferRow,
    type EvidenceLastStateInput,
    type EvidenceChainReconcileRow,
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
const issuing = (i: EvidenceChainIntentRow, latest: Partial<NonNullable<EvidenceChainIssuingRow['latestAttempt']>> | null): EvidenceChainIssuingRow => ({
    intent: i,
    latestAttempt: latest && { state: 'REFUSED', dispatchedAt: ago(60 * DAY), answeredAt: null, resolvedAt: null, ...latest },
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

const erpInvoice = (intentId: string, receivedAt: Date): EvidenceChainErpInvoiceRow => ({ intentId, receivedAt });

const offer = (quoteId: string, acceptedAt: Date, exclusion: EvidenceChainOfferRow['exclusion'] = null): EvidenceChainOfferRow => ({
    quoteId,
    quoteNumber: 9,
    revisionNumber: 2,
    acceptedAt,
    exclusion,
});

const read = <T,>(rows: T[], cut = false) => ({ rows, cut });

/**
 * The rows as the usecase hands them over. By default every entry is counted
 * in its status, the HANDED_OFF ones are the handed-off read, and the links
 * are split by state into the review and record reads.
 */
function input(over: {
    now?: Date;
    caps?: EvidenceChainInput['caps'];
    graceMs?: number;
    intents?: EvidenceChainIntentRow[];
    counts?: Partial<Record<CrmEvidenceChainStatus, number>>;
    events?: EvidenceChainEventRow[];
    links?: EvidenceChainLinkRow[];
    attempts?: EvidenceChainAttemptRow[];
    issuing?: EvidenceChainIssuingRow[];
    erpInvoices?: EvidenceChainErpInvoiceRow[];
    observations?: InvoiceBalanceObservationFacts[];
    facts?: InvoiceStatusFactFacts[];
    reconcile?: EvidenceChainReconcileRow[];
    reconcileCut?: boolean;
    openOffers?: number;
    offers?: EvidenceChainOfferRow[];
    offersCut?: boolean;
} = {}): EvidenceChainInput {
    const intents = over.intents ?? [];
    const counts: Partial<Record<CrmEvidenceChainStatus, number>> = {};
    for (const i of intents) counts[i.status as CrmEvidenceChainStatus] = (counts[i.status as CrmEvidenceChainStatus] ?? 0) + 1;
    const links = over.links ?? [];
    return {
        now: over.now ?? NOW,
        caps: over.caps ?? { ...CRM_EVIDENCE_CHAIN_READ_CAPS },
        graceMs: over.graceMs ?? 120_000,
        counts: over.counts ?? counts,
        handedOff: read(intents.filter((i) => i.status === 'HANDED_OFF')),
        events: read(over.events ?? []),
        attempts: read(over.attempts ?? []),
        issuing: read(over.issuing ?? []),
        erpInvoices: read(over.erpInvoices ?? []),
        reviewLinks: read(links.filter((l) => l.state === 'IN_REVIEW')),
        recordLinks: read(links.filter((l) => l.state !== 'IN_REVIEW')),
        observations: read(over.observations ?? []),
        facts: read(over.facts ?? []),
        reconcile: read(over.reconcile ?? [], over.reconcileCut ?? false),
        openOffers: over.openOffers ?? over.offers?.length ?? 0,
        offers: read(over.offers ?? [], over.offersCut ?? false),
        intents,
    };
}

function codes(v: ReturnType<typeof evidenceChainVerdict>, status: 'COMPLETE' | 'PARTIAL' = 'COMPLETE'): string[] {
    if (v.status !== status) throw new Error(`expected ${status}, got ${v.status}`);
    return v.gaps.map((g) => `${g.intentId ?? g.quoteId}:${g.code}`);
}

describe('the population', () => {
    it('is NOT_ASSESSED when nothing is in the chain, never "no gaps"', () => {
        expect(evidenceChainVerdict(input())).toEqual({ status: 'NOT_ASSESSED', now: NOW.toISOString(), reason: 'NO_INTENTS_IN_CHAIN' });
    });

    it('leaves out QUEUED and HELD entries, so a queue of them alone is NOT_ASSESSED', () => {
        const v = evidenceChainVerdict(input({ intents: [intent('q', 'QUEUED'), intent('h', 'HELD')], counts: {} }));
        expect(v.status).toBe('NOT_ASSESSED');
    });

    it('takes the population from the counts, not from the rows read', () => {
        const v = evidenceChainVerdict(input({ counts: { LINKED: 250, HANDED_OFF: 1 } }));
        expect(v).toMatchObject({ status: 'COMPLETE', assessed: 251, gaps: [] });
        expect(evidenceChainVerdict(input({ counts: { LINKED: 0 } })).status).toBe('NOT_ASSESSED');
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

    it('is decided only from the handed-off read, which the database narrows to entries with no effective reference', () => {
        const base = input({ intents: [intent('a', 'HANDED_OFF')], events: [handed('a', ago(30 * DAY))] });
        expect(codes(evidenceChainVerdict(base))).toEqual(['a:HANDED_OFF_NO_LINK']);
        expect(codes(evidenceChainVerdict({ ...base, handedOff: { rows: [], cut: false } }))).toEqual([]);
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

    it('judges only an EFFECTIVE reference of a LINKED entry, whatever rows it is given', () => {
        const v = evidenceChainVerdict(input({
            intents: [intent('b', 'LINKED'), intent('d', 'ISSUING')],
            links: [link('l1', 'b', 'SUPERSEDED', ago(30 * DAY)), link('l3', 'd', 'EFFECTIVE', ago(30 * DAY))],
        }));
        expect(codes(v)).toEqual([]);
    });

    it('raises one gap per entry, on its earliest reference with nothing live', () => {
        const v = evidenceChainVerdict(input({
            intents: [intent('b', 'LINKED')],
            links: [link('l2', 'b', 'EFFECTIVE', ago(20 * DAY)), link('l1', 'b', 'EFFECTIVE', ago(30 * DAY))],
        }));
        expect(v.status === 'COMPLETE' && v.gaps.map((g) => [g.code, g.since])).toEqual([['LINKED_NO_RECORD', ago(30 * DAY).toISOString()]]);
    });

    it('puts the database line exactly where the rule puts it', () => {
        expect(recordLinkCutoff(NOW).getTime()).toBe(NOW.getTime() - CRM_EVIDENCE_LINK_RECORD_DAYS * DAY);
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

    it('names an entry from the rows read by id, and none outside the chain', () => {
        const v = evidenceChainVerdict(input({
            intents: [intent('c', 'ISSUING'), intent('q', 'QUEUED')],
            attempts: [attempt('t1', 'c', 'UNKNOWN', ago(DAY)), attempt('t2', 'q', 'UNKNOWN', ago(DAY)), attempt('t3', 'gone', 'UNKNOWN', ago(DAY))],
        }));
        expect(codes(v)).toEqual(['c:ATTEMPT_UNRESOLVED']);
    });

    // A settled attempt is ISSUING_NO_INVOICE's to judge, once it has stood for 14 days.
    it('is not raised by a settled attempt', () => {
        for (const state of ['ACCEPTED', 'REFUSED', 'NOT_SENT', 'RESOLVED_LINKED', 'RESOLVED_NOT_ISSUED'] as const) {
            expect(codes(evidenceChainVerdict(input({ intents: [intent('c', 'ISSUING')], attempts: [attempt('t', 'c', state, ago(30 * DAY))] })))).toEqual([]);
        }
    });
});

describe('ISSUING_NO_INVOICE', () => {
    const threshold = CRM_EVIDENCE_ISSUE_RETRY_DAYS * DAY;
    const entry = intent('c', 'ISSUING', { issuerLockedAt: ago(90 * DAY) });
    const verdict = (latest: Parameters<typeof issuing>[1], over: Parameters<typeof input>[0] = {}) =>
        evidenceChainVerdict(input({ intents: [entry], issuing: [issuing(entry, latest)], ...over }));

    it.each(['REFUSED', 'NOT_SENT'] as const)('is a gap for a %s attempt nobody repeated, at the threshold and not one millisecond before', (state) => {
        expect(CRM_EVIDENCE_ISSUE_RETRY_DAYS).toBe(14);
        expect(codes(verdict({ state, answeredAt: ago(threshold - 1) }))).toEqual([]);
        const at = verdict({ state, answeredAt: ago(threshold) });
        expect(codes(at)).toEqual(['c:ISSUING_NO_INVOICE']);
        expect(at.status === 'COMPLETE' && at.gaps[0]).toMatchObject({ since: ago(threshold).toISOString(), ageDays: 14, status: 'ISSUING' });
    });

    it('measures an attempt reconciled as not issued from its reconciliation, not from the old answer', () => {
        expect(codes(verdict({ state: 'RESOLVED_NOT_ISSUED', answeredAt: ago(40 * DAY), resolvedAt: ago(DAY) }))).toEqual([]);
        expect(codes(verdict({ state: 'RESOLVED_NOT_ISSUED', answeredAt: ago(40 * DAY), resolvedAt: ago(threshold) }))).toEqual(['c:ISSUING_NO_INVOICE']);
    });

    it('falls back to when it was sent, then to when the issuer was fixed', () => {
        const sent = verdict({ dispatchedAt: ago(20 * DAY) });
        expect(sent.status === 'COMPLETE' && sent.gaps[0].since).toBe(ago(20 * DAY).toISOString());
        const none = verdict(null);
        expect(none.status === 'COMPLETE' && none.gaps[0].since).toBe(ago(90 * DAY).toISOString());
    });

    it('is closed by an open attempt, even one that has not run past its grace period', () => {
        expect(codes(verdict({}, { attempts: [attempt('t', 'c', 'DISPATCHING', ago(1000))] }))).toEqual([]);
        expect(codes(verdict({}, { attempts: [attempt('t', 'c', 'UNKNOWN', ago(DAY))] }))).toEqual(['c:ATTEMPT_UNRESOLVED']);
    });

    it('judges only an ISSUING entry whose latest attempt made no invoice, whatever rows it is given', () => {
        const linked = intent('l', 'LINKED');
        expect(codes(evidenceChainVerdict(input({ intents: [linked], issuing: [issuing(linked, {})] })))).toEqual([]);
        for (const state of ['ACCEPTED', 'RESOLVED_LINKED'] as const) expect(codes(verdict({ state }))).toEqual([]);
    });
});

describe('ERP_ALSO_ISSUED', () => {
    it('is a gap at once, once per entry and aged from the earliest, whatever the entry’s status is now', () => {
        for (const status of ['HANDED_OFF', 'ISSUING', 'LINKED', 'IN_REVIEW', 'HELD']) {
            const v = evidenceChainVerdict(input({
                intents: [intent('e', status)], events: [handed('e', ago(DAY))],
                erpInvoices: [erpInvoice('e', ago(0)), erpInvoice('e', ago(3 * DAY))],
            }));
            if (v.status !== 'COMPLETE') throw new Error(v.status);
            expect(v.gaps).toEqual([expect.objectContaining({ intentId: 'e', status, code: 'ERP_ALSO_ISSUED', next: 'SETTLE_ERP_INVOICE', ageDays: 3 })]);
        }
    });

    it('puts a held entry in the population, and only while it is unsettled', () => {
        const held = intent('h', 'HELD');
        expect(evidenceChainVerdict(input({ intents: [held], counts: {}, erpInvoices: [erpInvoice('h', ago(DAY))] }))).toMatchObject({ status: 'COMPLETE', assessed: 1 });
        expect(evidenceChainVerdict(input({ intents: [held], counts: {} })).status).toBe('NOT_ASSESSED');
    });

    it('comes before issuing again or attaching a number on the same entry, and not before anything else', () => {
        const refused = intent('u', 'ISSUING');
        const v = evidenceChainVerdict(input({
            intents: [refused, intent('z', 'HANDED_OFF'), intent('v', 'IN_REVIEW')],
            issuing: [issuing(refused, {})],
            events: [handed('z', ago(20 * DAY))],
            links: [link('lv', 'v', 'IN_REVIEW', ago(DAY))],
            erpInvoices: ['u', 'z', 'v'].map((id) => erpInvoice(id, ago(DAY))),
            reconcile: [{ intent: refused, state: 'NEEDS_REVIEW' }],
        }));
        const steps = v.status === 'COMPLETE' ? v.gaps.filter((g) => g.code !== 'ERP_ALSO_ISSUED').map((g) => [g.intentId, g.code, g.next]) : [];
        expect(steps).toEqual([
            ['v', 'IN_REVIEW_OPEN', 'DECIDE_REVIEW'],
            ['z', 'HANDED_OFF_NO_LINK', 'SETTLE_ERP_INVOICE'],
            ['u', 'ISSUING_NO_INVOICE', 'SETTLE_ERP_INVOICE'],
            ['u', 'REVISION_NOT_RECONCILED', 'COMPARE_WITH_QUOTE'],
        ]);
    });
});

describe('IN_REVIEW_OPEN', () => {
    it('is a gap however young, aged from the reference put to review', () => {
        const v = evidenceChainVerdict(input({ intents: [intent('d', 'IN_REVIEW')], links: [link('r', 'd', 'IN_REVIEW', ago(1000))] }));
        expect(codes(v)).toEqual(['d:IN_REVIEW_OPEN']);
        expect(v.status === 'COMPLETE' && v.gaps[0].ageDays).toBe(0);
    });
});

describe('REVISION_NOT_RECONCILED', () => {
    const reconciled = (i: EvidenceChainIntentRow, state: EvidenceChainReconcileRow['state']): EvidenceChainReconcileRow => ({ intent: i, state });

    it.each(['HANDED_OFF', 'ISSUING', 'IN_REVIEW'])('is a gap for a %s entry whose reconciliation reads NEEDS_REVIEW, read now', (status) => {
        const i = intent('r', status, { issuerLockedAt: ago(DAY) });
        const v = evidenceChainVerdict(input({ intents: [i], events: [handed('r', ago(DAY))], reconcile: [reconciled(i, 'NEEDS_REVIEW')] }));
        expect(codes(v)).toEqual(['r:REVISION_NOT_RECONCILED']);
        expect(v.status === 'COMPLETE' && v.gaps[0]).toMatchObject({ since: NOW.toISOString(), ageDays: 0, status });
    });

    it('is not a gap for an entry that reconciles', () => {
        const i = intent('r', 'HANDED_OFF');
        expect(codes(evidenceChainVerdict(input({ intents: [i], events: [handed('r', ago(DAY))], reconcile: [reconciled(i, 'RECONCILED')] })))).toEqual([]);
    });

    it('never judges a LINKED entry, nor one outside the chain, even when it does not reconcile', () => {
        const linked = intent('l', 'LINKED');
        const queued = intent('q', 'QUEUED');
        const v = evidenceChainVerdict(input({
            intents: [linked, queued],
            links: [link('ll', 'l', 'EFFECTIVE', ago(DAY))],
            reconcile: [reconciled(linked, 'NEEDS_REVIEW'), reconciled(queued, 'NEEDS_REVIEW')],
        }));
        expect(codes(v)).toEqual([]);
    });

    it('raises one gap per entry, beside its other gaps', () => {
        const i = intent('r', 'IN_REVIEW');
        const v = evidenceChainVerdict(input({
            intents: [i],
            links: [link('lr', 'r', 'IN_REVIEW', ago(DAY))],
            reconcile: [reconciled(i, 'NEEDS_REVIEW'), reconciled(i, 'NEEDS_REVIEW')],
        }));
        expect(codes(v)).toEqual(['r:IN_REVIEW_OPEN', 'r:REVISION_NOT_RECONCILED']);
    });

    it('at its cap plus one is PARTIAL: every other gap is listed, and the mismatches found among the entries compared', () => {
        expect(CRM_EVIDENCE_CHAIN_READ_CAPS.reconcile).toBe(EVIDENCE_RECONCILE_MAX);
        expect(EVIDENCE_RECONCILE_MAX).toBe(200);
        // Three handoffs' worth of entries under way, and one lost reply among them.
        const rows = Array.from({ length: EVIDENCE_RECONCILE_MAX + 1 }, (_, n) => intent(`h${String(n).padStart(3, '0')}`, 'HANDED_OFF'));
        const lost = intent('lost', 'ISSUING');
        const v = evidenceChainVerdict(input({
            intents: [...rows, lost],
            events: rows.map((r, n) => handed(r.id, ago(n === 0 ? 30 * DAY : DAY))),
            attempts: [attempt('t', 'lost', 'UNKNOWN', ago(DAY))],
            reconcile: rows.slice(0, EVIDENCE_RECONCILE_MAX).map((r, n) => reconciled(r, n === 7 ? 'NEEDS_REVIEW' : 'RECONCILED')),
            reconcileCut: true,
        }));
        expect(codes(v, 'PARTIAL')).toEqual(['lost:ATTEMPT_UNRESOLVED', 'h000:HANDED_OFF_NO_LINK', 'h007:REVISION_NOT_RECONCILED']);
        expect(v).toMatchObject({ assessed: 202, reconcileCut: { cap: 200 }, offersCut: null });
    });

    it('is never COMPLETE while entries were left uncompared, even with nothing found', () => {
        const i = intent('r', 'HANDED_OFF');
        const v = evidenceChainVerdict(input({ intents: [i], events: [handed('r', ago(DAY))], reconcile: [reconciled(i, 'RECONCILED')], reconcileCut: true }));
        expect(v).toMatchObject({ status: 'PARTIAL', gaps: [] });
    });
});

describe('completeness', () => {
    // The reconciliation and the accepted quotes each feed one code and close none: their cut is PARTIAL.
    const names = (Object.keys(CRM_EVIDENCE_CHAIN_READ_CAPS) as CrmEvidenceChainReadName[]).filter((n) => n !== 'reconcile' && n !== 'offers');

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
        const v = evidenceChainVerdict({ ...base, facts: { rows: [], cut: true }, handedOff: { rows: base.handedOff.rows, cut: true } });
        expect(v).toMatchObject({ status: 'INCOMPLETE', cutReads: ['handedOff', 'facts'] });
    });

    it('is INCOMPLETE, not PARTIAL, when another read is cut beside the reconciliation', () => {
        const base = input({ intents: [intent('a', 'HANDED_OFF')], events: [handed('a', ago(30 * DAY))], reconcileCut: true });
        const v = evidenceChainVerdict({ ...base, facts: { rows: [], cut: true } });
        expect(v).toMatchObject({ status: 'INCOMPLETE', cutReads: ['facts', 'reconcile'], gaps: [] });
    });

    it('is INCOMPLETE even when the counts say the chain is empty', () => {
        const v = evidenceChainVerdict({ ...input(), handedOff: { rows: [], cut: true } });
        expect(v.status).toBe('INCOMPLETE');
    });
});

describe('order', () => {
    it('groups by code in the closed order, then oldest first, then by id, whatever the input order', () => {
        const refused = intent('u', 'ISSUING');
        const rows = {
            issuing: [issuing(refused, { answeredAt: ago(15 * DAY) })],
            offers: [offer('q2', ago(15 * DAY)), offer('q1', ago(15 * DAY)), offer('q0', ago(16 * DAY))],
            intents: [
                refused,
                intent('z', 'HANDED_OFF'), intent('y', 'HANDED_OFF'), intent('x', 'LINKED'),
                intent('w', 'ISSUING'), intent('v', 'IN_REVIEW'),
            ],
            events: [handed('z', ago(20 * DAY)), handed('y', ago(20 * DAY))],
            links: [link('lx', 'x', 'EFFECTIVE', ago(9 * DAY)), link('lv', 'v', 'IN_REVIEW', ago(2 * DAY))],
            attempts: [attempt('tw', 'w', 'UNKNOWN', ago(DAY))],
            erpInvoices: [erpInvoice('w', ago(DAY)), erpInvoice('u', ago(2 * DAY))],
        };
        const forward = evidenceChainVerdict(input(rows));
        const backward = evidenceChainVerdict(input({
            intents: [...rows.intents].reverse(),
            events: [...rows.events].reverse(),
            links: [...rows.links].reverse(),
            attempts: rows.attempts,
            issuing: rows.issuing,
            erpInvoices: [...rows.erpInvoices].reverse(),
            offers: [...rows.offers].reverse(),
        }));
        expect(codes(forward)).toEqual(['w:ATTEMPT_UNRESOLVED', 'u:ERP_ALSO_ISSUED', 'w:ERP_ALSO_ISSUED', 'v:IN_REVIEW_OPEN', 'y:HANDED_OFF_NO_LINK', 'z:HANDED_OFF_NO_LINK', 'u:ISSUING_NO_INVOICE',
            'q0:ACCEPTED_NOT_OFFERED', 'q1:ACCEPTED_NOT_OFFERED', 'q2:ACCEPTED_NOT_OFFERED', 'x:LINKED_NO_RECORD']);
        expect(codes(backward)).toEqual(codes(forward));
        expect(forward.status === 'COMPLETE' && forward.counts).toEqual({
            ATTEMPT_UNRESOLVED: 1, ERP_ALSO_ISSUED: 2, IN_REVIEW_OPEN: 1, HANDED_OFF_NO_LINK: 2, ISSUING_NO_INVOICE: 1, ACCEPTED_NOT_OFFERED: 3, LINKED_NO_RECORD: 1, REVISION_NOT_RECONCILED: 0,
        });
    });
});

describe('ACCEPTED_NOT_OFFERED', () => {
    const threshold = CRM_EVIDENCE_ACCEPTED_OFFER_DAYS * DAY;

    it('is a gap at 14 days from the recorded acceptance and not one millisecond before', () => {
        expect(CRM_EVIDENCE_ACCEPTED_OFFER_DAYS).toBe(14);
        expect(acceptedOfferCutoff(NOW)).toEqual(ago(threshold));
        expect(codes(evidenceChainVerdict(input({ offers: [offer('q', ago(threshold - 1))] })))).toEqual([]);
        const at = evidenceChainVerdict(input({ offers: [offer('q', ago(threshold))] }));
        expect(at.status === 'COMPLETE' && at.gaps).toEqual([{
            intentId: null, quoteId: 'q', quoteNumber: 9, revisionNumber: 2, status: 'ACCEPTED',
            code: 'ACCEPTED_NOT_OFFERED', next: 'OFFER_TO_FINANCE', since: ago(threshold).toISOString(), ageDays: 14,
        }]);
    });

    it.each([
        [null, 'OFFER_TO_FINANCE'],
        ['ORDER_REQUIRED', 'OPEN_ORDER'],
        ['ORDER_NOT_CONFIRMED', 'CONFIRM_ORDER'],
        ['INTEGRITY', 'CHECK_QUOTE'],
    ] as const)('stopped by %s, is listed all the same, and the step is %s', (exclusion, next) => {
        const v = evidenceChainVerdict(input({ offers: [offer('q', ago(20 * DAY), exclusion)] }));
        expect(v.status === 'COMPLETE' && v.gaps.map((g) => g.next)).toEqual([next]);
    });

    it.each(['ORDER_CANCELLED', 'DEAL_LOST', 'ACCOUNT_PRIVATE', 'NOT_ACCEPTED'] as const)('is dropped when it was ended between two reads (%s)', (exclusion) => {
        expect(codes(evidenceChainVerdict(input({ offers: [offer('q', ago(20 * DAY), exclusion)] })))).toEqual([]);
    });

    it('is assessed on its own: a young accepted quote is something to check, and nothing at all is not', () => {
        expect(evidenceChainVerdict(input({ openOffers: 1 }))).toMatchObject({ status: 'COMPLETE', assessed: 0, openOffers: 1, gaps: [] });
        expect(evidenceChainVerdict(input({ openOffers: 0 })).status).toBe('NOT_ASSESSED');
    });

    it('at its cap plus one is PARTIAL: the oldest are listed beside every other gap, and only the cut read is named', () => {
        expect(CRM_EVIDENCE_CHAIN_READ_CAPS.offers).toBe(CRM_EVIDENCE_OFFERS_MAX);
        const v = evidenceChainVerdict(input({
            intents: [intent('a', 'HANDED_OFF')], events: [handed('a', ago(30 * DAY))],
            offers: [offer('q', ago(20 * DAY))], offersCut: true, openOffers: 201,
        }));
        expect(codes(v, 'PARTIAL')).toEqual(['a:HANDED_OFF_NO_LINK', 'q:ACCEPTED_NOT_OFFERED']);
        expect(v).toMatchObject({ openOffers: 201, reconcileCut: null, offersCut: { cap: 200 } });
    });
});

describe('the next step', () => {
    it('is named for every gap an entry can have', () => {
        const refused = intent('u', 'ISSUING');
        const review = intent('v', 'IN_REVIEW');
        const v = evidenceChainVerdict(input({
            intents: [intent('w', 'ISSUING'), review, intent('z', 'HANDED_OFF'), refused, intent('x', 'LINKED'), intent('h', 'HELD')],
            erpInvoices: [erpInvoice('h', ago(DAY))],
            attempts: [attempt('tw', 'w', 'UNKNOWN', ago(DAY))],
            links: [link('lv', 'v', 'IN_REVIEW', ago(DAY)), link('lx', 'x', 'EFFECTIVE', ago(9 * DAY))],
            events: [handed('z', ago(20 * DAY))],
            issuing: [issuing(refused, {})],
            offers: [offer('q', ago(20 * DAY))],
            reconcile: [{ intent: review, state: 'NEEDS_REVIEW' }],
        }));
        const steps = Object.fromEntries(v.status === 'COMPLETE' ? v.gaps.map((g) => [g.code, g.next]) : []);
        expect(steps).toEqual({
            ATTEMPT_UNRESOLVED: 'RECONCILE_ATTEMPT',
            ERP_ALSO_ISSUED: 'SETTLE_ERP_INVOICE',
            IN_REVIEW_OPEN: 'DECIDE_REVIEW',
            HANDED_OFF_NO_LINK: 'ATTACH_INVOICE',
            ISSUING_NO_INVOICE: 'ISSUE_AGAIN',
            ACCEPTED_NOT_OFFERED: 'OFFER_TO_FINANCE',
            LINKED_NO_RECORD: 'RECORD_STANDING',
            REVISION_NOT_RECONCILED: 'COMPARE_WITH_QUOTE',
        });
        expect(Object.keys(steps).sort()).toEqual([...CRM_EVIDENCE_GAP_CODES].sort());
        for (const step of Object.values(steps)) expect(CRM_EVIDENCE_NEXT_STEPS).toContain(step);
    });

    it('does not say to issue again an entry that cannot be issued because it no longer matches its quote', () => {
        const refused = intent('u', 'ISSUING');
        const v = evidenceChainVerdict(input({ intents: [refused], issuing: [issuing(refused, {})], reconcile: [{ intent: refused, state: 'NEEDS_REVIEW' }] }));
        expect(v.status === 'COMPLETE' && v.gaps.map((g) => [g.code, g.next])).toEqual([
            ['ISSUING_NO_INVOICE', 'COMPARE_WITH_QUOTE'],
            ['REVISION_NOT_RECONCILED', 'COMPARE_WITH_QUOTE'],
        ]);
    });
});

describe('the last thing confirmed about an entry', () => {
    const last = (over: Partial<EvidenceLastStateInput>) =>
        lastConfirmedState({ now: NOW, attempt: null, links: [], observations: [], facts: [], ...over });
    const tried = (state: EvidenceChainAttemptRow['state'], over: Partial<{ answeredAt: Date | null; resolvedAt: Date | null }> = {}) =>
        ({ state, dispatchedAt: ago(9 * DAY), answeredAt: null, resolvedAt: null, ...over });
    const numbered = (id: string, state: string, at: Date) => ({ id, state, externalIssuer: 'Books', externalReference: `INV-${id}`, recordedAt: at });

    it('is nothing while nothing is, and while an attempt is being sent or its outcome is unknown', () => {
        expect(last({})).toBeNull();
        expect(last({ attempt: tried('UNKNOWN') })).toBeNull();
        expect(last({ attempt: tried('DISPATCHING') })).toBeNull();
        // One that made an invoice is told by its reference.
        expect(last({ attempt: tried('ACCEPTED') })).toBeNull();
    });

    it('is an attempt that made no invoice, at its reconciliation, else its answer, else when it was sent', () => {
        expect(last({ attempt: tried('NOT_SENT') })).toEqual({ kind: 'ATTEMPT', state: 'NOT_SENT', at: ago(9 * DAY).toISOString() });
        expect(last({ attempt: tried('REFUSED', { answeredAt: ago(8 * DAY) }) })).toMatchObject({ at: ago(8 * DAY).toISOString() });
        expect(last({ attempt: tried('RESOLVED_NOT_ISSUED', { answeredAt: ago(8 * DAY), resolvedAt: ago(DAY) }) })).toMatchObject({ at: ago(DAY).toISOString() });
    });

    it('is the latest recorded of the reference, the balance and the facts', () => {
        const attached = numbered('e', 'EFFECTIVE', ago(5 * DAY));
        expect(last({ attempt: tried('REFUSED'), links: [attached] })).toEqual({
            kind: 'INVOICE', issuer: 'Books', reference: 'INV-e', inReview: false, at: ago(5 * DAY).toISOString(),
        });
        const balance = observation('o', 'e', { observedAt: ago(4 * DAY), unpaidMinor: 400 });
        expect(last({ links: [attached], observations: [balance] })).toEqual({ kind: 'BALANCE', state: 'PARTIAL', at: ago(4 * DAY).toISOString() });
        const voided = fact('f', 'e', { factKind: 'VOIDED', factCode: 'CREDIT_NOTE', recordedAt: ago(3 * DAY) });
        expect(last({ links: [attached], observations: [balance], facts: [voided] })).toEqual({ kind: 'FACT', state: 'VOIDED', at: ago(3 * DAY).toISOString() });
        const review = numbered('r', 'IN_REVIEW', ago(DAY));
        expect(last({ links: [attached, review], observations: [balance], facts: [voided] })).toMatchObject({ kind: 'INVOICE', reference: 'INV-r', inReview: true });
    });

    it('leaves out a balance withdrawn, a fact retracted, and a record on a reference that is not attached', () => {
        const attached = numbered('e', 'EFFECTIVE', ago(5 * DAY));
        const facts = [fact('f', 'e'), fact('g', 'e', { factKind: 'RETRACTED', factCode: 'OTHER', occurredAt: null, retractsFactId: 'f' })];
        const observations = [
            observation('o', 'e'),
            observation('p', 'e', { amountMinor: null, unpaidMinor: null, sourceTimestamp: null, correctsObservationId: 'o' }),
        ];
        expect(last({ links: [attached], observations, facts })).toMatchObject({ kind: 'INVOICE', reference: 'INV-e' });
        expect(last({ links: [numbered('r', 'IN_REVIEW', ago(5 * DAY))], observations: [observation('o', 'r')], facts: [fact('f', 'r')] }))
            .toMatchObject({ kind: 'INVOICE', reference: 'INV-r' });
    });
});
