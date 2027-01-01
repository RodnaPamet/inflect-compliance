/**
 * What leaves for VIES and how its answers are read (Inflect Business P30.1).
 * Whatever is not a plain yes or no about the number asked is UNKNOWN, never
 * INVALID.
 */
import {
    readViesAnswer, restsOnNumber, traderNameDiffers, vatCheckStanding, VIES_SERVICE_CODES, viesNumberOf, viesNumberOfText, viesRequestBody,
} from '@/lib/erp/checks/vies-answer';

const DE = { country: 'DE', number: '123456789' };
const BG = { country: 'BG', number: '200000613' };
const yes = (over: Record<string, unknown> = {}) => JSON.stringify({
    countryCode: 'DE', vatNumber: '123456789', requestDate: '2027-01-04T10:11:12.123Z', valid: true, requestIdentifier: 'WAPIAAAAY1234567', name: 'KUNDE GMBH', address: 'HAUPTSTR 1\n10115 BERLIN', ...over,
});

describe('the number', () => {
    it('is written with the prefix VIES uses', () => {
        expect(viesNumberOf('GR', '123456789')).toEqual({ country: 'EL', number: '123456789' });
        expect(viesNumberOfText('EL123456789')).toEqual({ country: 'EL', number: '123456789' });
        expect(viesNumberOfText('GR123456789')).toEqual({ country: 'EL', number: '123456789' });
        expect(viesNumberOfText('BG200000613')).toEqual(BG);
    });
    it('is none for a country outside the EU, a wrong shape, or nothing', () => {
        expect(viesNumberOf('US', '123456789')).toBeNull();
        expect(viesNumberOf('GB', '123456789')).toBeNull();
        expect(viesNumberOf('DE', '12345')).toBeNull();
        expect(viesNumberOf('BG', '12')).toBeNull();
        expect(viesNumberOfText(null)).toBeNull();
    });
    it('matters for VAT only when it is another member state\'s', () => {
        expect([restsOnNumber(DE), restsOnNumber(BG), restsOnNumber(null)]).toEqual([true, false, false]);
    });
});

it('sends two VAT numbers and nothing else', () => {
    expect(viesRequestBody(DE, BG)).toEqual({ countryCode: 'DE', vatNumber: '123456789', requesterMemberStateCode: 'BG', requesterNumber: '200000613' });
    expect(viesRequestBody(DE, null)).toEqual({ countryCode: 'DE', vatNumber: '123456789' });
});

describe('an answer', () => {
    it('of yes keeps the consultation number, the day and the trader', () => {
        expect(readViesAnswer(200, yes(), DE, true)).toEqual({
            outcome: 'VALID', serviceCode: null, consultationNumber: 'WAPIAAAAY1234567', answeredOn: '2027-01-04', traderName: 'KUNDE GMBH', traderAddress: 'HAUPTSTR 1 10115 BERLIN',
        });
    });
    it('of no is INVALID', () => {
        expect(readViesAnswer(200, yes({ valid: false, name: '---', address: '---' }), DE, true)).toMatchObject({ outcome: 'INVALID', serviceCode: null, traderName: null });
    });
    it('keeps no consultation number nobody asked for, and says when one was not given', () => {
        expect(readViesAnswer(200, yes(), DE, false).consultationNumber).toBeNull();
        expect(readViesAnswer(200, yes({ requestIdentifier: '' }), DE, true)).toMatchObject({ outcome: 'VALID', consultationNumber: null });
    });
    it.each(VIES_SERVICE_CODES.map((c) => [c]))('%s is unknown, never invalid', (code) => {
        expect(readViesAnswer(200, JSON.stringify({ actionSucceed: false, errorWrappers: [{ error: code }] }), DE, true)).toMatchObject({ outcome: 'UNKNOWN', serviceCode: code, answeredOn: null });
        // The older shape of the same failure: `valid: false` beside an error is not a no.
        expect(readViesAnswer(200, yes({ valid: false, userError: code }), DE, true)).toMatchObject({ outcome: 'UNKNOWN', serviceCode: code });
    });
    it.each([
        ['an outage page', 503, '<html>Service Unavailable</html>', 'SERVICE_UNAVAILABLE'],
        ['a page that is not JSON', 200, '<html>', 'UNEXPECTED_ANSWER'],
        ['an empty body', 200, '', 'UNEXPECTED_ANSWER'],
        ['a list', 200, '[]', 'UNEXPECTED_ANSWER'],
        ['no verdict', 200, '{}', 'UNEXPECTED_ANSWER'],
        ['a verdict in text', 200, yes({ valid: 'false' }), 'UNEXPECTED_ANSWER'],
        ['a verdict under an error status', 500, yes({ valid: false }), 'UNEXPECTED_ANSWER'],
        ['a verdict about another number', 200, yes({ vatNumber: '999999999', valid: false }), 'UNEXPECTED_ANSWER'],
        ['a verdict about another country', 200, yes({ countryCode: 'FR', valid: false }), 'UNEXPECTED_ANSWER'],
        ['a verdict without a day', 200, yes({ requestDate: undefined }), 'UNEXPECTED_ANSWER'],
        ['a verdict with an impossible day', 200, yes({ requestDate: '2027-13-40' }), 'UNEXPECTED_ANSWER'],
        ['a failure without a code', 200, JSON.stringify({ actionSucceed: false }), 'UNEXPECTED_ANSWER'],
    ])('%s is unknown', (_name, status, text, serviceCode) => {
        expect(readViesAnswer(status, text, DE, true)).toMatchObject({ outcome: 'UNKNOWN', serviceCode, consultationNumber: null });
    });
});

it('compares names by their letters alone, and says nothing when VIES names nobody', () => {
    expect(traderNameDiffers('Kunde GmbH', 'KUNDE  G.M.B.H.')).toBe(false);
    expect(traderNameDiffers('Kunde GmbH', 'Nachfolger GmbH')).toBe(true);
    expect(traderNameDiffers('Kunde GmbH', null)).toBeNull();
});

describe('how a number stands', () => {
    const at = (day: number, outcome: 'VALID' | 'INVALID' | 'UNKNOWN' | null) => ({ outcome, answeredOn: outcome === 'VALID' || outcome === 'INVALID' ? new Date(Date.UTC(2027, 0, day)) : null, requestedAt: new Date(Date.UTC(2027, 0, day)), settledAt: outcome === null ? null : new Date(Date.UTC(2027, 0, day, 0, 1)) });
    it('is unchecked while only questions without an answer were asked', () => {
        const lost = at(4, 'UNKNOWN');
        expect(vatCheckStanding([])).toEqual({ state: 'UNCHECKED', answer: null, unanswered: null });
        expect(vatCheckStanding([lost])).toEqual({ state: 'UNCHECKED', answer: null, unanswered: lost });
    });
    it('keeps the older answer through an outage, and shows the outage beside it', () => {
        const [valid, outage] = [at(2, 'VALID'), at(9, 'UNKNOWN')];
        expect(vatCheckStanding([valid, outage])).toEqual({ state: 'VALID', answer: valid, unanswered: outage });
        expect(vatCheckStanding([valid, outage, at(10, 'INVALID')])).toMatchObject({ state: 'INVALID', unanswered: null });
    });
    it('goes by the day of the answer, so an old check written down late overrides nothing', () => {
        const typedLate = { ...at(11, 'VALID'), answeredOn: new Date(Date.UTC(2027, 0, 1)) };
        expect(vatCheckStanding([at(10, 'INVALID'), typedLate])).toMatchObject({ state: 'INVALID', unanswered: null });
    });
    it('at a moment that passed knows nothing of what came after', () => {
        const checks = [at(2, 'VALID'), at(9, 'INVALID')];
        expect(vatCheckStanding(checks, new Date(Date.UTC(2027, 0, 5))).state).toBe('VALID');
        expect(vatCheckStanding(checks, new Date(Date.UTC(2027, 0, 1))).state).toBe('UNCHECKED');
        // Asked before the moment and answered after it: nothing was known yet.
        expect(vatCheckStanding(checks, new Date(Date.UTC(2027, 0, 2, 0, 0, 30)))).toMatchObject({ state: 'UNCHECKED', unanswered: checks[0] });
    });
});
