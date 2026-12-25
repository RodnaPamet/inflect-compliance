/**
 * The finance queue screens' pure parts (Inflect Business P06.3d, P07.1b,
 * P07.3c): the list query the status filter names, the API paths of the queue
 * and the handoffs, and the hold, release, handoff, reference, review, issue,
 * reconcile, balance and fact bodies, each of which the route's own strict
 * schema accepts, so the dialogs never send a body the API refuses. The value
 * lists the screens spell out are the server's own, and the fact kinds and the
 * corrections they offer follow the server's rules.
 */
import { randomUUID } from 'crypto';
import {
    CrmInvoiceBalanceCheckBody,
    CrmInvoiceFactBody,
    CrmInvoiceHandoffCommitBody,
    CrmInvoiceHandoffListQuery,
    CrmInvoiceHandoffPreviewBody,
    CrmInvoiceIntentHoldBody,
    CrmInvoiceIntentListQuery,
    CrmInvoiceIntentReleaseBody,
    CrmInvoiceIssueBody,
    CrmInvoiceReconcileBody,
    CrmInvoiceReferenceBody,
    CrmInvoiceReviewBody,
    CRM_INVOICE_RECONCILE_REASON_VALUES,
} from '@/app-layer/schemas/crm/invoice-intent.schemas';
import type { CrmInvoiceAttemptCandidates, CrmInvoiceUnresolvedReason } from '@/app-layer/usecases/crm/invoice-issue';
import {
    CRM_INVOICE_ATTEMPT_OUTCOMES,
    CRM_INVOICE_ATTEMPT_STATES,
    CRM_INVOICE_RESOLVE_LINK_REASONS,
    CRM_INVOICE_RESOLVE_NOT_ISSUED_REASONS,
} from '@/lib/crm/accounting/issue';
import { CRM_INVOICE_BALANCE_CORRECTIONS, CRM_INVOICE_FACT_CODES, CRM_INVOICE_FACT_KINDS } from '@/lib/crm/invoice-status';
import { CRM_INVOICE_HANDOFF_MAX } from '@/app-layer/usecases/crm/invoice-handoffs';
import { CRM_INVOICE_CONFIRM_REASONS, CRM_INVOICE_DISMISS_REASONS } from '@/app-layer/usecases/crm/invoice-links';
import {
    ATTEMPT_OUTCOME_VALUES,
    ATTEMPT_RESOLUTION_VALUES,
    ATTEMPT_STATE_VALUES,
    attemptCandidatesPath,
    attemptOutcomeKey,
    attemptResolutionKey,
    BALANCE_CORRECTION_VALUES,
    balanceAsOfOf,
    balanceCheckBody,
    candidateMayBeLinked,
    correctableObservationIds,
    effectiveLinkOf,
    factBody,
    issueBody,
    issueConnectionOptions,
    issueOutcomeOf,
    RECONCILE_NOT_ISSUED_REASON_VALUES,
    RECONCILE_UNRESOLVED_VALUES,
    reconcileBody,
    RECORDABLE_FACT_KINDS,
    recordableFactKinds,
    retractableFactIds,
    SEARCH_INCOMPLETE_VALUES,
    unknownAttempt,
    type AttemptWire,
    type ConnectionWire,
    type FactWire,
    type ObservationWire,
    changedHandoffPreviewOf,
    handoffBody,
    HANDOFF_PREVIEW_CHANGED,
    handoffDownloadPath,
    handoffListPath,
    handoffSelectionKey,
    HANDOFF_MAX,
    HANDOFF_PAGE_SIZE,
    holdBody,
    INTENT_HOLD_REASON_VALUES,
    INTENT_PAGE_SIZE,
    intentListPath,
    intentListQuery,
    queuedForHandoffPath,
    referenceBody,
    referenceInReview,
    releaseBody,
    reviewBody,
    reviewReasonOptions,
    shortDigest,
    sourceTimestampOf,
    type LinkWire,
} from '@/app/t/[tenantSlug]/(app)/crm/finance/finance-ui';

describe('the finance queue list query', () => {
    it('keeps a known status and drops anything else', () => {
        expect(intentListQuery({ status: 'HELD' })).toEqual({ status: 'HELD' });
        expect(intentListQuery({ status: 'QUEUED' })).toEqual({ status: 'QUEUED' });
        expect(intentListQuery({ status: 'ISSUED' })).toEqual({});
        expect(intentListQuery({ status: 'held' })).toEqual({});
        expect(intentListQuery({ status: null })).toEqual({});
        expect(intentListQuery({})).toEqual({});
    });

    it("names one page of the API's list, which the route's query schema reads back", () => {
        expect(intentListPath({})).toBe(`/crm/finance/intents?limit=${INTENT_PAGE_SIZE}`);
        const path = intentListPath({ status: 'HELD' }, 'c-1');
        expect(path).toBe(`/crm/finance/intents?status=HELD&limit=${INTENT_PAGE_SIZE}&cursor=c-1`);
        const params = Object.fromEntries(new URL(path, 'https://x.test').searchParams);
        expect(CrmInvoiceIntentListQuery.parse(params)).toEqual({ status: 'HELD', limit: INTENT_PAGE_SIZE, cursor: 'c-1' });
    });

    it('shortens a digest to its first twelve characters', () => {
        expect(shortDigest('a'.repeat(64))).toBe('a'.repeat(12));
    });
});

describe('the hold body', () => {
    it('asks for a reason first', () => {
        expect(holdBody({ reasonCode: null, note: 'a note' }, 1, randomUUID())).toEqual({ ok: false, missing: 'reason' });
    });

    it('asks for a note when the reason is another one, and a blank note is no note', () => {
        expect(holdBody({ reasonCode: 'OTHER', note: '   ' }, 1, randomUUID())).toEqual({ ok: false, missing: 'note' });
        const built = holdBody({ reasonCode: 'OTHER', note: '  Customer asked to wait. ' }, 3, 'cmd-1');
        expect(built).toEqual({ ok: true, body: { reasonCode: 'OTHER', note: 'Customer asked to wait.', expectedVersion: 3, commandId: 'cmd-1' } });
    });

    it('builds a body the route accepts for every reason, with and without a note', () => {
        for (const reasonCode of INTENT_HOLD_REASON_VALUES) {
            const note = reasonCode === 'OTHER' ? 'Why' : '';
            const built = holdBody({ reasonCode, note }, 2, randomUUID());
            if (!built.ok) throw new Error(`no body for ${reasonCode}`);
            expect(CrmInvoiceIntentHoldBody.safeParse(built.body).success).toBe(true);
            if (reasonCode !== 'OTHER') expect(built.body).not.toHaveProperty('note');
        }
    });
});

describe('the release body', () => {
    it('leaves a blank note out, and the route accepts both shapes', () => {
        const bare = releaseBody({ note: ' ' }, 4, randomUUID());
        expect(bare).not.toHaveProperty('note');
        expect(CrmInvoiceIntentReleaseBody.safeParse(bare).success).toBe(true);
        const noted = releaseBody({ note: ' Checked. ' }, 4, randomUUID());
        expect(noted.note).toBe('Checked.');
        expect(CrmInvoiceIntentReleaseBody.safeParse(noted).success).toBe(true);
    });
});

// ─── The handoff and the invoice references (P07.1b) ─────────────────────────

describe('the handoff paths and body', () => {
    it('reads the queued entries at the handoff’s own bound, which the list route reads back', () => {
        const path = queuedForHandoffPath();
        const params = Object.fromEntries(new URL(path, 'https://x.test').searchParams);
        expect(CrmInvoiceIntentListQuery.parse(params)).toEqual({ status: 'QUEUED', limit: HANDOFF_MAX });
        expect(HANDOFF_MAX).toBe(CRM_INVOICE_HANDOFF_MAX);
    });

    it('names one page of handoffs, which the route’s query schema reads back', () => {
        expect(handoffListPath()).toBe(`/crm/finance/handoffs?limit=${HANDOFF_PAGE_SIZE}`);
        const path = handoffListPath('c-2');
        const params = Object.fromEntries(new URL(path, 'https://x.test').searchParams);
        expect(CrmInvoiceHandoffListQuery.parse(params)).toEqual({ limit: HANDOFF_PAGE_SIZE, cursor: 'c-2' });
    });

    it('names a handoff’s file by its id alone, encoded', () => {
        expect(handoffDownloadPath('b_1')).toBe('/crm/finance/handoffs/b_1/download');
        expect(handoffDownloadPath('a/b')).toBe('/crm/finance/handoffs/a%2Fb/download');
    });

    it('keys a command on the entries chosen, in order', () => {
        expect(handoffSelectionKey(['a', 'b'])).toBe(handoffSelectionKey(['a', 'b']));
        expect(handoffSelectionKey(['a', 'b'])).not.toBe(handoffSelectionKey(['b', 'a']));
        expect(handoffSelectionKey(['a', 'b'])).not.toBe(handoffSelectionKey(['a']));
    });

    it('builds a commit the route accepts, a copy of the selection naming the preview it confirms', () => {
        const ids = ['i1', 'i2'];
        const body = handoffBody(ids, randomUUID(), 'c'.repeat(64));
        expect(CrmInvoiceHandoffCommitBody.safeParse(body).success).toBe(true);
        expect(body.expectedContentHash).toBe('c'.repeat(64));
        expect(CrmInvoiceHandoffPreviewBody.safeParse({ intentIds: body.intentIds }).success).toBe(true);
        expect(body.intentIds).not.toBe(ids);
    });

    it('reads the preview a changed-queue refusal carries, and nothing else', () => {
        const preview = { contractVersion: 'v', issuer: 'MANUAL', rows: [], instructionCount: 0, totals: [], contentHash: 'd'.repeat(64) };
        expect(HANDOFF_PREVIEW_CHANGED).toBe('CRM_INVOICE_HANDOFF_PREVIEW_CHANGED');
        expect(changedHandoffPreviewOf({ reason: HANDOFF_PREVIEW_CHANGED, preview })).toBe(preview);
        expect(changedHandoffPreviewOf(null)).toBeNull();
        expect(changedHandoffPreviewOf({ reason: HANDOFF_PREVIEW_CHANGED })).toBeNull();
        expect(changedHandoffPreviewOf({ preview: [preview] })).toBeNull();
        expect(changedHandoffPreviewOf({ preview: { ...preview, contentHash: 'not-a-hash' } })).toBeNull();
        expect(changedHandoffPreviewOf({ preview: { ...preview, rows: null } })).toBeNull();
        expect(changedHandoffPreviewOf({ preview: { ...preview, totals: undefined } })).toBeNull();
        expect(changedHandoffPreviewOf({ preview: { ...preview, instructionCount: '0' } })).toBeNull();
    });
});

describe('the invoice reference body', () => {
    const now = Date.parse('2026-12-14T10:00:00.000Z');

    it('names what is missing, in the form’s order', () => {
        const draft = { issuer: ' ', reference: 'INV-1', day: '2026-12-10', note: '' };
        expect(referenceBody(draft, 1, 'cmd-00000001', now)).toEqual({ ok: false, missing: 'issuer' });
        expect(referenceBody({ ...draft, issuer: 'Acme Books', reference: ' ' }, 1, 'cmd-00000001', now)).toEqual({ ok: false, missing: 'reference' });
        expect(referenceBody({ ...draft, issuer: 'Acme Books', day: '' }, 1, 'cmd-00000001', now)).toEqual({ ok: false, missing: 'day' });
        expect(referenceBody({ ...draft, issuer: 'Acme Books', day: '2026-13-40' }, 1, 'cmd-00000001', now)).toEqual({ ok: false, missing: 'day' });
    });

    it('trims, sends the invoice day as its UTC midnight, and the route accepts it', () => {
        const built = referenceBody({ issuer: ' Acme Books ', reference: ' INV-2026-0042 ', day: '2026-12-10', note: ' ' }, 4, 'cmd-00000002', now);
        expect(built).toEqual({
            ok: true,
            body: {
                externalIssuer: 'Acme Books',
                externalReference: 'INV-2026-0042',
                sourceTimestamp: '2026-12-10T00:00:00.000Z',
                expectedVersion: 4,
                commandId: 'cmd-00000002',
            },
        });
        if (built.ok) expect(CrmInvoiceReferenceBody.safeParse(built.body).success).toBe(true);
        const noted = referenceBody({ issuer: 'Acme Books', reference: 'INV-1', day: '2026-12-10', note: ' Paper copy. ' }, 4, 'cmd-00000002', now);
        expect(noted.ok && noted.body.note).toBe('Paper copy.');
    });

    it('never sends a day UTC has not reached as a time to come', () => {
        // 23:30 UTC on the 13th is already the 14th in Sofia.
        const lateEvening = Date.parse('2026-12-13T23:30:00.000Z');
        expect(sourceTimestampOf('2026-12-14', lateEvening)).toBe('2026-12-13T23:30:00.000Z');
        expect(sourceTimestampOf('2026-12-13', lateEvening)).toBe('2026-12-13T00:00:00.000Z');
        expect(sourceTimestampOf('not a day', lateEvening)).toBeNull();
    });
});

describe('the review decision', () => {
    const differs = { id: 'l1', reviewReasonCode: 'REFERENCE_DIFFERS' as const };
    const elsewhere = { id: 'l2', reviewReasonCode: 'REFERENCE_ON_ANOTHER_INTENT' as const };

    it('offers the confirmation that fits the review, another reason, and every dismissal reason', () => {
        expect(reviewReasonOptions('CONFIRM', 'REFERENCE_DIFFERS')).toEqual(['PRIOR_REFERENCE_WRONG', 'OTHER']);
        expect(reviewReasonOptions('CONFIRM', 'REFERENCE_ON_ANOTHER_INTENT')).toEqual(['DISTINCT_INVOICES', 'OTHER']);
        expect(reviewReasonOptions('CONFIRM', 'ISSUED_BY_ERP')).toEqual(['ERP_INVOICE_STANDS', 'OTHER']);
        expect(reviewReasonOptions('CONFIRM', null)).toEqual(['OTHER']);
        expect(reviewReasonOptions('DISMISS', 'REFERENCE_DIFFERS')).toEqual([...CRM_INVOICE_DISMISS_REASONS]);
        expect(reviewReasonOptions(null, 'REFERENCE_DIFFERS')).toEqual([]);
        for (const reason of reviewReasonOptions('CONFIRM', 'REFERENCE_DIFFERS')) {
            expect(CRM_INVOICE_CONFIRM_REASONS as readonly string[]).toContain(reason);
        }
    });

    it('names what is missing and refuses a reason that does not fit, before anything is sent', () => {
        expect(reviewBody({ decision: null, reasonCode: null, note: '' }, differs, 1, 'cmd-00000003')).toEqual({ ok: false, missing: 'decision' });
        expect(reviewBody({ decision: 'CONFIRM', reasonCode: null, note: '' }, differs, 1, 'cmd-00000003')).toEqual({ ok: false, missing: 'reason' });
        expect(reviewBody({ decision: 'CONFIRM', reasonCode: 'DISTINCT_INVOICES', note: '' }, differs, 1, 'cmd-00000003')).toEqual({
            ok: false,
            missing: 'reason',
        });
        expect(reviewBody({ decision: 'DISMISS', reasonCode: 'OTHER', note: ' ' }, differs, 1, 'cmd-00000003')).toEqual({ ok: false, missing: 'note' });
    });

    it('builds a body the route accepts for every reason it offers', () => {
        for (const link of [differs, elsewhere]) {
            for (const decision of ['CONFIRM', 'DISMISS'] as const) {
                for (const reasonCode of reviewReasonOptions(decision, link.reviewReasonCode)) {
                    const built = reviewBody({ decision, reasonCode, note: reasonCode === 'OTHER' ? 'Why' : '' }, link, 2, randomUUID());
                    if (!built.ok) throw new Error(`no body for ${decision} ${reasonCode}`);
                    expect(built.body.linkId).toBe(link.id);
                    expect(CrmInvoiceReviewBody.safeParse(built.body).success).toBe(true);
                }
            }
        }
    });

    it('finds the reference an entry waits on', () => {
        const link = (id: string, state: 'EFFECTIVE' | 'IN_REVIEW' | 'DISMISSED' | 'SUPERSEDED') => ({ id, state }) as LinkWire;
        expect(referenceInReview([link('a', 'EFFECTIVE'), link('b', 'IN_REVIEW')])?.id).toBe('b');
        expect(referenceInReview([link('a', 'EFFECTIVE'), link('c', 'DISMISSED')])).toBeNull();
    });
});

// ─── Issuing through a connection and the invoice's standing (P07.3c) ───────

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

describe('the value lists the issue screens spell out', () => {
    it('are the server’s own', () => {
        expect([...ATTEMPT_STATE_VALUES]).toEqual([...CRM_INVOICE_ATTEMPT_STATES]);
        expect([...ATTEMPT_OUTCOME_VALUES]).toEqual([...CRM_INVOICE_ATTEMPT_OUTCOMES]);
        expect([...ATTEMPT_RESOLUTION_VALUES]).toEqual([...CRM_INVOICE_RESOLVE_LINK_REASONS, ...CRM_INVOICE_RESOLVE_NOT_ISSUED_REASONS]);
        expect([...RECONCILE_NOT_ISSUED_REASON_VALUES]).toEqual([...CRM_INVOICE_RECONCILE_REASON_VALUES]);
        expect([...BALANCE_CORRECTION_VALUES]).toEqual([...CRM_INVOICE_BALANCE_CORRECTIONS]);
        expect([...RECORDABLE_FACT_KINDS]).toEqual(CRM_INVOICE_FACT_KINDS.filter((k) => k !== 'RETRACTED'));
        // The two unions the server states only as types.
        const unresolved: Same<(typeof RECONCILE_UNRESOLVED_VALUES)[number], CrmInvoiceUnresolvedReason> = true;
        const incomplete: Same<(typeof SEARCH_INCOMPLETE_VALUES)[number], NonNullable<CrmInvoiceAttemptCandidates['search']['incompleteReason']>> = true;
        expect([unresolved, incomplete]).toEqual([true, true]);
        expect(new Set(RECONCILE_UNRESOLVED_VALUES).size).toBe(RECONCILE_UNRESOLVED_VALUES.length);
    });

    it('name a message for a known code and none for a code this build does not know', () => {
        expect(attemptOutcomeKey('TIMEOUT')).toBe('crm.finance.attempt.outcome.TIMEOUT');
        expect(attemptOutcomeKey('SOMETHING_NEW')).toBeNull();
        expect(attemptOutcomeKey(null)).toBeNull();
        expect(attemptResolutionKey('TAGGED_IN_BOOK')).toBe('crm.finance.attempt.resolution.TAGGED_IN_BOOK');
        expect(attemptResolutionKey('tagged_in_book')).toBeNull();
    });
});

function connection(id: string, over: Partial<ConnectionWire> = {}): ConnectionWire {
    return {
        id,
        provider: 'FIXTURE',
        connectionLabel: `Book ${id}`,
        writesEnabled: true,
        capability: null,
        disabledAt: null,
        disabledByUserId: null,
        version: 1,
        createdByUserId: 'u-1',
        createdAt: '2026-12-14T08:00:00.000Z',
        updatedAt: '2026-12-14T08:00:00.000Z',
        linkCounts: { customers: 1, items: 1 },
        ...over,
    } as ConnectionWire;
}

function attempt(id: string, over: Partial<AttemptWire> = {}): AttemptWire {
    return {
        id,
        intentId: 'i1',
        connectionId: 'c1',
        attemptNumber: 1,
        contractVersion: 'crm-invoice-issue/1',
        requestHash: 'a'.repeat(64),
        attemptReference: `inflect:${id}`,
        state: 'UNKNOWN',
        effectiveState: 'UNKNOWN',
        outcomeCode: 'TIMEOUT',
        answerStatus: null,
        providerInvoiceId: null,
        providerInvoiceNumber: null,
        linkId: null,
        dispatchedAt: '2026-12-14T09:00:00.000Z',
        answeredAt: null,
        startedByUserId: 'u-1',
        version: 2,
        resolvedByUserId: null,
        resolvedAt: null,
        resolutionReasonCode: null,
        note: null,
        bookCheckedAt: null,
        ...over,
    } as AttemptWire;
}

describe('issuing through a connection', () => {
    it('offers the books that take writes, and only the entry’s own once it is fixed', () => {
        const books = [connection('c1'), connection('c2', { writesEnabled: false }), connection('c3', { disabledAt: '2026-12-14T09:00:00.000Z' }), connection('c4')];
        expect(issueConnectionOptions(books, null).map((c) => c.id)).toEqual(['c1', 'c4']);
        expect(issueConnectionOptions(books, 'c4').map((c) => c.id)).toEqual(['c4']);
        // The entry's own book, no longer taking writes, is offered as nothing, never as another book.
        expect(issueConnectionOptions(books, 'c2')).toEqual([]);
    });

    it('asks for a book, and builds a body the route accepts', () => {
        expect(issueBody(null, 3, 'cmd')).toEqual({ ok: false, missing: 'connection' });
        const built = issueBody('c1', 3, randomUUID());
        expect(built.ok).toBe(true);
        if (built.ok) expect(CrmInvoiceIssueBody.parse(built.body)).toEqual(built.body);
    });

    it('reads an issue’s answer from the attempt it settled', () => {
        expect(issueOutcomeOf({ effectiveState: 'ACCEPTED' })).toBe('ISSUED');
        expect(issueOutcomeOf({ effectiveState: 'RESOLVED_LINKED' })).toBe('ISSUED');
        expect(issueOutcomeOf({ effectiveState: 'REFUSED' })).toBe('REFUSED');
        expect(issueOutcomeOf({ effectiveState: 'NOT_SENT' })).toBe('NOT_SENT');
        expect(issueOutcomeOf({ effectiveState: 'RESOLVED_NOT_ISSUED' })).toBe('NOT_SENT');
        // Still being sent is not an answer: the book may hold the invoice.
        expect(issueOutcomeOf({ effectiveState: 'DISPATCHING' })).toBe('UNKNOWN');
        expect(issueOutcomeOf({ effectiveState: 'UNKNOWN' })).toBe('UNKNOWN');
    });

    it('finds the attempt to reconcile, and names its book search by its ids, encoded', () => {
        expect(unknownAttempt([attempt('a1', { effectiveState: 'REFUSED' }), attempt('a2')])!.id).toBe('a2');
        expect(unknownAttempt([attempt('a1', { effectiveState: 'ACCEPTED' })])).toBeNull();
        expect(attemptCandidatesPath('i 1', 'a/2')).toBe('/crm/finance/intents/i%201/attempts/a%2F2/candidates');
    });

    it('lets finance name a candidate only when its figures are the entry’s and no other entry holds it', () => {
        expect(candidateMayBeLinked({ matchesFigures: true, linkedIntentId: null })).toBe(true);
        expect(candidateMayBeLinked({ matchesFigures: false, linkedIntentId: null })).toBe(false);
        expect(candidateMayBeLinked({ matchesFigures: true, linkedIntentId: 'i2' })).toBe(false);
    });
});

describe('the reconciliation body', () => {
    const now = Date.parse('2026-12-14T15:00:00.000Z');
    const a = attempt('a1', { version: 4 });
    const draft = { resolution: null, externalReference: '', day: '', untagged: false, reasonCode: null, note: '' } as const;

    it('names what is missing, in the form’s order', () => {
        expect(reconcileBody(draft, a, 'cmd', now)).toEqual({ ok: false, missing: 'resolution' });
        expect(reconcileBody({ ...draft, resolution: 'LINK', externalReference: 'INV-1' }, a, 'cmd', now)).toEqual({ ok: false, missing: 'reference' });
        expect(reconcileBody({ ...draft, resolution: 'LINK', externalReference: '1'.repeat(19) }, a, 'cmd', now)).toEqual({ ok: false, missing: 'reference' });
        expect(reconcileBody({ ...draft, resolution: 'LINK', externalReference: '42' }, a, 'cmd', now)).toEqual({ ok: false, missing: 'day' });
        expect(reconcileBody({ ...draft, resolution: 'LINK', externalReference: '42', day: '2026-12-14', untagged: true, note: '  ' }, a, 'cmd', now)).toEqual({
            ok: false,
            missing: 'note',
        });
        expect(reconcileBody({ ...draft, resolution: 'NOT_ISSUED' }, a, 'cmd', now)).toEqual({ ok: false, missing: 'reason' });
        expect(reconcileBody({ ...draft, resolution: 'NOT_ISSUED', reasonCode: 'OTHER' }, a, 'cmd', now)).toEqual({ ok: false, missing: 'note' });
    });

    it('links the book’s invoice with the attempt’s version and the day as UTC midnight, which the route accepts', () => {
        const built = reconcileBody({ ...draft, resolution: 'LINK', externalReference: ' 42 ', day: '2026-12-13' }, a, randomUUID(), now);
        expect(built.ok).toBe(true);
        if (!built.ok) return;
        expect(built.body).toEqual(
            expect.objectContaining({ attemptId: 'a1', expectedVersion: 4, resolution: 'LINK', externalReference: '42', sourceTimestamp: '2026-12-13T00:00:00.000Z' }),
        );
        expect(built.body).not.toHaveProperty('note');
        expect(CrmInvoiceReconcileBody.parse(built.body)).toEqual(built.body);
    });

    it('records no invoice for every reason it offers, and the route accepts each', () => {
        for (const reasonCode of RECONCILE_NOT_ISSUED_REASON_VALUES) {
            const built = reconcileBody({ ...draft, resolution: 'NOT_ISSUED', reasonCode, note: 'Checked the book.' }, a, randomUUID(), now);
            expect(built.ok).toBe(true);
            if (!built.ok) continue;
            expect(built.body).not.toHaveProperty('externalReference');
            expect(built.body).not.toHaveProperty('sourceTimestamp');
            expect(CrmInvoiceReconcileBody.parse(built.body)).toEqual(built.body);
        }
    });
});

function observation(id: string, over: Partial<ObservationWire> = {}): ObservationWire {
    return {
        id,
        linkId: 'l1',
        source: 'FINANCE_CHECK',
        connectionId: null,
        currency: 'EUR',
        amountMinor: 480_000,
        unpaidMinor: 300_000,
        operationCount: null,
        sourceTimestamp: '2026-12-13T23:59:59.999Z',
        observedAt: '2026-12-14T09:00:00.000Z',
        recordedByUserId: 'u-1',
        correctsObservationId: null,
        correctionCode: null,
        note: null,
        correctedById: null,
        ...over,
    } as ObservationWire;
}

function fact(id: string, kind: FactWire['kind'], code: string, over: Partial<FactWire> = {}): FactWire {
    return {
        id,
        linkId: 'l1',
        kind,
        code,
        occurredAt: kind === 'RETRACTED' ? null : '2026-12-13T00:00:00.000Z',
        externalReference: null,
        retractsFactId: null,
        note: null,
        recordedByUserId: 'u-1',
        recordedAt: '2026-12-14T09:00:00.000Z',
        retractedById: null,
        ...over,
    } as FactWire;
}

describe('the invoice’s standing', () => {
    it('is about the attached invoice', () => {
        const links = [{ id: 'l0', state: 'SUPERSEDED' }, { id: 'l1', state: 'EFFECTIVE' }] as unknown as LinkWire[];
        expect(effectiveLinkOf(links)!.id).toBe('l1');
        expect(effectiveLinkOf([])).toBeNull();
    });

    it('offers the fact kinds the server would take, as the facts stand', () => {
        expect(recordableFactKinds([], 'l1')).toEqual(['DELIVERED', 'VOIDED', 'DISPUTE_OPENED']);
        const disputed = [fact('f1', 'DISPUTE_OPENED', 'PRICE')];
        expect(recordableFactKinds(disputed, 'l1')).toEqual(['DELIVERED', 'VOIDED', 'DISPUTE_CLOSED']);
        const voided = [fact('f2', 'VOIDED', 'CREDIT_NOTE')];
        expect(recordableFactKinds(voided, 'l1')).not.toContain('VOIDED');
        // A retracted void no longer stands.
        const retracted = [...voided, fact('f3', 'RETRACTED', 'ENTERED_IN_ERROR', { retractsFactId: 'f2' })];
        expect(recordableFactKinds(retracted, 'l1')).toContain('VOIDED');
        // A fact on another invoice reference says nothing about this one.
        expect(recordableFactKinds([fact('f4', 'VOIDED', 'OTHER', { linkId: 'l0' })], 'l1')).toContain('VOIDED');
    });

    it('offers a retraction only of a live fact, never of a retraction', () => {
        const facts = [fact('f1', 'DELIVERED', 'EMAIL'), fact('f2', 'VOIDED', 'CREDIT_NOTE'), fact('f3', 'RETRACTED', 'ENTERED_IN_ERROR', { retractsFactId: 'f2' })];
        const ids = retractableFactIds(facts, 'l1');
        expect(ids.has('f1')).toBe(true);
        expect(ids.has('f2')).toBe(false);
        expect(ids.has('f3')).toBe(false);
    });

    it('offers a correction only of finance’s own checks that still count', () => {
        const rows = [
            observation('o1'),
            observation('o2', { source: 'CONNECTION_READ', connectionId: 'c1' }),
            observation('o3', { unpaidMinor: 0, correctsObservationId: 'o4', correctionCode: 'WRONG_AMOUNT' }),
            observation('o4', { correctedById: 'o3' }),
        ];
        const ids = correctableObservationIds(rows, 'l1');
        expect(ids.has('o1')).toBe(true);
        expect(ids.has('o2')).toBe(false);
        expect(ids.has('o3')).toBe(true);
        expect(ids.has('o4')).toBe(false);
    });

    it('states a check as of the end of its day, never after now', () => {
        const now = Date.parse('2026-12-14T15:00:00.000Z');
        expect(balanceAsOfOf('2026-12-13', now)).toBe('2026-12-13T23:59:59.999Z');
        expect(balanceAsOfOf('2026-12-14', now)).toBe('2026-12-14T15:00:00.000Z');
        expect(balanceAsOfOf('not a day', now)).toBeNull();
    });
});

describe('the balance check body', () => {
    const now = Date.parse('2026-12-14T15:00:00.000Z');
    const blank = { unpaid: '', day: '', correctionCode: null, note: '' } as const;

    it('names what is missing', () => {
        expect(balanceCheckBody(blank, 'o1', 'cmd', now)).toEqual({ ok: false, missing: 'correction' });
        expect(balanceCheckBody({ ...blank, correctionCode: 'OTHER' }, 'o1', 'cmd', now)).toEqual({ ok: false, missing: 'note' });
        expect(balanceCheckBody(blank, null, 'cmd', now)).toEqual({ ok: false, missing: 'unpaid' });
        expect(balanceCheckBody({ ...blank, unpaid: '1800.00' }, null, 'cmd', now)).toEqual({ ok: false, missing: 'day' });
    });

    it('records a check, corrects one and withdraws one, each a body the route accepts', () => {
        const check = balanceCheckBody({ ...blank, unpaid: ' 3000.00 ', day: '2026-12-13' }, null, randomUUID(), now);
        const correction = balanceCheckBody({ ...blank, unpaid: '0', day: '2026-12-14', correctionCode: 'WRONG_AMOUNT', note: 'Paid in full.' }, 'o1', randomUUID(), now);
        const withdrawal = balanceCheckBody({ ...blank, unpaid: '99', day: '2026-12-14', correctionCode: 'ENTERED_IN_ERROR' }, 'o1', randomUUID(), now);
        for (const built of [check, correction, withdrawal]) {
            expect(built.ok).toBe(true);
            if (built.ok) expect(CrmInvoiceBalanceCheckBody.parse(built.body)).toEqual(built.body);
        }
        if (check.ok) expect(check.body).toEqual(expect.objectContaining({ unpaid: '3000.00', sourceTimestamp: '2026-12-13T23:59:59.999Z' }));
        if (correction.ok) expect(correction.body).toEqual(expect.objectContaining({ correctsObservationId: 'o1', correctionCode: 'WRONG_AMOUNT', note: 'Paid in full.' }));
        // A withdrawal states no figures, whatever the form still holds.
        if (withdrawal.ok) {
            expect(withdrawal.body).not.toHaveProperty('unpaid');
            expect(withdrawal.body).not.toHaveProperty('sourceTimestamp');
        }
    });
});

describe('the fact body', () => {
    const now = Date.parse('2026-12-14T15:00:00.000Z');
    const blank = { kind: null, code: null, day: '', externalReference: '', note: '' } as const;

    it('names what is missing, and refuses a code of another kind', () => {
        expect(factBody(blank, null, 'cmd', now)).toEqual({ ok: false, missing: 'kind' });
        expect(factBody({ ...blank, kind: 'DELIVERED' }, null, 'cmd', now)).toEqual({ ok: false, missing: 'code' });
        expect(factBody({ ...blank, kind: 'DELIVERED', code: 'CREDIT_NOTE' }, null, 'cmd', now)).toEqual({ ok: false, missing: 'code' });
        expect(factBody({ ...blank, kind: 'DELIVERED', code: 'OTHER' }, null, 'cmd', now)).toEqual({ ok: false, missing: 'note' });
        expect(factBody({ ...blank, kind: 'DELIVERED', code: 'EMAIL' }, null, 'cmd', now)).toEqual({ ok: false, missing: 'day' });
    });

    it('records every kind and code it offers, and a retraction with no time, each a body the route accepts', () => {
        for (const kind of RECORDABLE_FACT_KINDS) {
            for (const code of CRM_INVOICE_FACT_CODES[kind]) {
                const built = factBody({ ...blank, kind, code, day: '2026-12-13', externalReference: kind === 'VOIDED' ? ' CN-7 ' : 'ignored', note: 'Why.' }, null, randomUUID(), now);
                expect(built.ok).toBe(true);
                if (!built.ok) continue;
                expect(CrmInvoiceFactBody.parse(built.body)).toEqual(built.body);
                expect(built.body.occurredAt).toBe('2026-12-13T00:00:00.000Z');
                if (kind === 'VOIDED') expect(built.body.externalReference).toBe('CN-7');
                else expect(built.body).not.toHaveProperty('externalReference');
            }
        }
        const retraction = factBody({ ...blank, kind: 'DELIVERED', code: 'ENTERED_IN_ERROR', day: '2026-12-13' }, 'f1', randomUUID(), now);
        expect(retraction.ok).toBe(true);
        if (!retraction.ok) return;
        expect(retraction.body).toEqual({ kind: 'RETRACTED', code: 'ENTERED_IN_ERROR', retractsFactId: 'f1', commandId: expect.any(String) });
        expect(CrmInvoiceFactBody.parse(retraction.body)).toEqual(retraction.body);
    });
});
