/**
 * The finance queue screens' pure parts (Inflect Business P06.3d, P07.1b):
 * the list query the status filter names, the API paths of the queue and the
 * handoffs, and the hold, release, handoff, reference and review bodies, each
 * of which the route's own strict schema accepts, so the dialogs never send a
 * body the API refuses.
 */
import { randomUUID } from 'crypto';
import {
    CrmInvoiceHandoffCommitBody,
    CrmInvoiceHandoffListQuery,
    CrmInvoiceHandoffPreviewBody,
    CrmInvoiceIntentHoldBody,
    CrmInvoiceIntentListQuery,
    CrmInvoiceIntentReleaseBody,
    CrmInvoiceReferenceBody,
    CrmInvoiceReviewBody,
} from '@/app-layer/schemas/crm/invoice-intent.schemas';
import { CRM_INVOICE_HANDOFF_MAX } from '@/app-layer/usecases/crm/invoice-handoffs';
import { CRM_INVOICE_CONFIRM_REASONS, CRM_INVOICE_DISMISS_REASONS } from '@/app-layer/usecases/crm/invoice-links';
import {
    handoffBody,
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

    it('builds a commit the route accepts, a copy of the selection', () => {
        const ids = ['i1', 'i2'];
        const body = handoffBody(ids, randomUUID());
        expect(CrmInvoiceHandoffCommitBody.safeParse(body).success).toBe(true);
        expect(CrmInvoiceHandoffPreviewBody.safeParse({ intentIds: body.intentIds }).success).toBe(true);
        expect(body.intentIds).not.toBe(ids);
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
