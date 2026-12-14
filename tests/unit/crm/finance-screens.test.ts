/**
 * The finance queue screens' pure parts (Inflect Business P06.3d): the list
 * query the status filter names, the API path of one page, and the hold and
 * release bodies, each of which the route's own strict schema accepts, so the
 * dialogs never send a body the API refuses.
 */
import { randomUUID } from 'crypto';
import {
    CrmInvoiceIntentHoldBody,
    CrmInvoiceIntentListQuery,
    CrmInvoiceIntentReleaseBody,
} from '@/app-layer/schemas/crm/invoice-intent.schemas';
import {
    holdBody,
    INTENT_HOLD_REASON_VALUES,
    INTENT_PAGE_SIZE,
    intentListPath,
    intentListQuery,
    releaseBody,
    shortDigest,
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
