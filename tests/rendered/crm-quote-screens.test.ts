/**
 * The pure parts of CRM's quote screens (Inflect Business P06.3c).
 *
 *   1. The form's estimate is the server's pricing: two units at €2,000 net
 *      with a 20% tax are €4,800 gross (the phase's gate), a tax-inclusive
 *      price takes the tax out, and a quantity typed with a comma is a decimal.
 *   2. What the form, the decision dialog and the presentation dialog send is
 *      what the routes' strict schemas accept, and a missing reason, method
 *      or time is named before anything is sent.
 *   3. A customer link's address is built from the token alone, encoded, and
 *      a command id has the server's shape.
 */
import {
    CrmQuoteCreateBody,
    CrmQuoteDecisionBody,
    CrmQuotePresentationBody,
    CrmQuoteDocumentLinkBody,
} from '@/app-layer/schemas/crm/quote.schemas';
import {
    emptyLine,
    estimateQuote,
    instantOf,
    lineBody,
    newQuoteCommandId,
    type QuoteLineDraft,
} from '@/app/t/[tenantSlug]/(app)/crm/quotes/quote-ui';
import { decisionBody } from '@/app/t/[tenantSlug]/(app)/crm/quotes/QuoteDecisionModal';
import { presentationBody } from '@/app/t/[tenantSlug]/(app)/crm/quotes/QuotePresentationModal';
import { customerLinkAddress, QUOTE_LINK_DAY_CHOICES } from '@/app/t/[tenantSlug]/(app)/crm/quotes/QuoteLinkModal';

function line(over: Partial<QuoteLineDraft>): QuoteLineDraft {
    return { ...emptyLine(), lineLabel: 'Consulting day', ...over };
}

const HASH = 'a'.repeat(64);

describe('the form’s estimate', () => {
    it('two units at €2,000 net with a 20% tax are €4,800 gross', () => {
        const estimate = estimateQuote([line({ quantity: '2', unitPrice: '2000' })], 'EUR', 'NET', '20');
        expect(estimate.ok).toBe(true);
        if (!estimate.ok) return;
        expect(estimate.quote.netMinor).toBe(400_000);
        expect(estimate.quote.taxMinor).toBe(80_000);
        expect(estimate.quote.grossMinor).toBe(480_000);
    });

    it('a tax-inclusive price takes the tax out of the same gross', () => {
        const estimate = estimateQuote([line({ quantity: '2', unitPrice: '2400' })], 'EUR', 'GROSS', '20');
        expect(estimate.ok && [estimate.quote.netMinor, estimate.quote.grossMinor]).toEqual([400_000, 480_000]);
    });

    it('reads a comma as a decimal point and a line’s own rate over the default', () => {
        const estimate = estimateQuote([line({ quantity: '1,5', unitPrice: '10,00', taxRatePercent: '9' })], 'EUR', 'NET', '20');
        expect(estimate.ok && [estimate.quote.netMinor, estimate.quote.taxMinor]).toEqual([1500, 135]);
    });

    it('names the line whose discount or rate it cannot read', () => {
        expect(estimateQuote([line({ quantity: '1', unitPrice: '1', discountPercent: 'x' })], 'EUR', 'NET', '20')).toEqual({
            ok: false,
            reason: 'DISCOUNT_FORMAT',
            line: 0,
        });
        expect(estimateQuote([], 'EUR', 'NET', '20')).toMatchObject({ ok: false, reason: 'NO_LINES' });
    });
});

describe('what the screens send', () => {
    it('a new quote’s body passes the create schema', () => {
        const body = {
            lines: [lineBody(line({ quantity: ' 2 ', unitPrice: '2 000,50', discountPercent: '5' }))],
            priceBasis: 'NET',
            validUntil: '2027-01-31',
            dealId: 'deal_1',
            createKey: newQuoteCommandId('quote'),
        };
        expect(body.lines[0]).toEqual({ quantity: '2', lineLabel: 'Consulting day', unitPrice: '2000.50', discountPercent: '5' });
        expect(CrmQuoteCreateBody.safeParse(body).success).toBe(true);
    });

    const draft = { reasonCode: null, note: '', method: null, day: '2026-12-10', time: '14:30', signatoryName: '', reference: '' };

    it('an acceptance needs a method and a valid time, and passes the decision schema', () => {
        expect(decisionBody('ACCEPT', draft, HASH, 'cmd-12345678')).toEqual({ ok: false, missing: 'method' });
        expect(decisionBody('ACCEPT', { ...draft, method: 'EMAIL', time: '25:00x' }, HASH, 'cmd-12345678')).toEqual({ ok: false, missing: 'time' });
        const built = decisionBody('ACCEPT', { ...draft, method: 'SIGNED_DOCUMENT', signatoryName: ' A. Buyer ', reference: 'PO-7' }, HASH, 'cmd-12345678');
        expect(built.ok).toBe(true);
        if (!built.ok) return;
        expect(built.body).toMatchObject({ action: 'ACCEPT', expectedHash: HASH, acceptance: { method: 'SIGNED_DOCUMENT', signatoryName: 'A. Buyer', reference: 'PO-7' } });
        expect(CrmQuoteDecisionBody.safeParse(built.body).success).toBe(true);
    });

    it('a return or a decline needs a reason, and passes the decision schema', () => {
        expect(decisionBody('RETURN', draft, HASH, 'cmd-12345678')).toEqual({ ok: false, missing: 'reason' });
        const built = decisionBody('DECLINE', { ...draft, reasonCode: 'PRICE', note: ' too dear ' }, HASH, 'cmd-12345678');
        expect(built).toEqual({ ok: true, body: { action: 'DECLINE', expectedHash: HASH, commandId: 'cmd-12345678', reasonCode: 'PRICE', note: 'too dear' } });
        if (built.ok) expect(CrmQuoteDecisionBody.safeParse(built.body).success).toBe(true);
    });

    it('a presentation needs a channel and a time, and names a link only for the link channel', () => {
        const base = { channel: null, day: '2026-12-10', time: '09:05', presentedToName: '', note: '', linkId: 'link_1' };
        expect(presentationBody(base, HASH, 'cmd-12345678')).toEqual({ ok: false, missing: 'channel' });
        const byLink = presentationBody({ ...base, channel: 'LINK' }, HASH, 'cmd-12345678');
        const inPerson = presentationBody({ ...base, channel: 'IN_PERSON' }, HASH, 'cmd-12345678');
        expect(byLink.ok && byLink.body.linkId).toBe('link_1');
        expect(inPerson.ok && 'linkId' in inPerson.body).toBe(false);
        for (const built of [byLink, inPerson]) if (built.ok) expect(CrmQuotePresentationBody.safeParse(built.body).success).toBe(true);
    });

    it('every link length on offer is one the link schema takes', () => {
        for (const days of QUOTE_LINK_DAY_CHOICES) {
            expect(CrmQuoteDocumentLinkBody.safeParse({ locale: 'bg', expiresInDays: days, commandId: 'cmd-12345678' }).success).toBe(true);
        }
    });
});

describe('links and commands', () => {
    it('a customer link’s address is the public document route with the token encoded', () => {
        expect(customerLinkAddress('https://app.example', 'cql_a/b')).toBe('https://app.example/api/crm-quote-document/cql_a%2Fb');
    });

    it('a command id has the server’s shape', () => {
        expect(newQuoteCommandId('decide')).toMatch(/^[A-Za-z0-9._:-]{8,200}$/);
    });

    it('a malformed day or time is no instant', () => {
        expect(instantOf('2026-12-10', '9:05')).toBeNull();
        expect(instantOf('10.12.2026', '09:05')).toBeNull();
        expect(typeof instantOf('2026-12-10', '09:05')).toBe('string');
    });
});
