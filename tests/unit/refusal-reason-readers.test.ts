/**
 * The client-safe refusal readers a page uses to choose its own sentence.
 *
 * Each reader answers one question about a parsed API error body: does it
 * carry THIS named reason in `error.details.reason`? The page shows its
 * translated sentence on yes and the server's generic message on no, so a
 * reader must say yes for its own reason only, and must say no (never throw)
 * for a body that is not an API error at all: a network failure, a proxy's
 * HTML page parsed to a string, or an error with no details.
 */
import { ASSET_NAME_TAKEN, isAssetNameTaken } from '@/lib/asset-name-taken';
import {
    RISK_APPETITE_CHANGED_SINCE_VIEWED,
    isAppetiteChangedSinceViewed,
} from '@/lib/risk-appetite-approval';
import {
    VENDOR_ACTIVATION_NEEDS_REVIEW,
    VENDOR_NAME_TAKEN,
    VENDOR_REASSESSMENT_IN_PROGRESS,
    isVendorActivationNeedsReview,
    isVendorNameTaken,
    isVendorReassessmentInProgress,
} from '@/lib/vendor-refusal-reasons';
import {
    TRUST_CENTER_COMPOSE_NEEDS_ADMIN_MANAGE,
    trustCenterComposeRefusal,
} from '@/lib/trust-center/compose-refusals';

const refusal = (reason: unknown) => ({ error: { message: 'Refused', details: { reason } } });

/** Bodies that carry no reason at all, however they are shaped. */
const NOT_A_REFUSAL: ReadonlyArray<[string, unknown]> = [
    ['null', null],
    ['undefined', undefined],
    ['a string body', 'Bad Gateway'],
    ['a number', 502],
    ['an empty object', {}],
    ['an error of null', { error: null }],
    ['an error with no details', { error: { message: 'Conflict' } }],
    ['details of null', { error: { details: null } }],
    ['details with no reason', { error: { details: { field: 'name' } } }],
    ['a reason at the top level', { reason: ASSET_NAME_TAKEN }],
    ['a reason under error, not details', { error: { reason: ASSET_NAME_TAKEN } }],
];

const BOOLEAN_READERS: ReadonlyArray<[string, (body: unknown) => boolean, string]> = [
    ['isAssetNameTaken', isAssetNameTaken, ASSET_NAME_TAKEN],
    ['isAppetiteChangedSinceViewed', isAppetiteChangedSinceViewed, RISK_APPETITE_CHANGED_SINCE_VIEWED],
    ['isVendorNameTaken', isVendorNameTaken, VENDOR_NAME_TAKEN],
    ['isVendorActivationNeedsReview', isVendorActivationNeedsReview, VENDOR_ACTIVATION_NEEDS_REVIEW],
    [
        'isVendorReassessmentInProgress',
        isVendorReassessmentInProgress,
        VENDOR_REASSESSMENT_IN_PROGRESS,
    ],
];

describe('a yes-or-no refusal reader', () => {
    it.each(BOOLEAN_READERS)('%s says yes to its own reason', (_name, read, reason) => {
        expect(read(refusal(reason))).toBe(true);
    });

    it.each(BOOLEAN_READERS)('%s says no to every other reader’s reason', (name, read) => {
        const others = BOOLEAN_READERS.filter(([n]) => n !== name).map(([, , r]) => r);
        expect(others.map((r) => read(refusal(r)))).toEqual(others.map(() => false));
    });

    it.each(BOOLEAN_READERS)('%s says no to a body that is not a refusal', (_name, read) => {
        expect(NOT_A_REFUSAL.map(([, body]) => read(body))).toEqual(NOT_A_REFUSAL.map(() => false));
    });

    it('compares the reason exactly, not by case or prefix', () => {
        expect(isAssetNameTaken(refusal(ASSET_NAME_TAKEN.toLowerCase()))).toBe(false);
        expect(isVendorNameTaken(refusal(`${VENDOR_NAME_TAKEN}_AGAIN`))).toBe(false);
        expect(isAppetiteChangedSinceViewed(refusal([RISK_APPETITE_CHANGED_SINCE_VIEWED]))).toBe(false);
    });
});

describe('the trust-center compose refusal reader', () => {
    it('names the reason it knows', () => {
        expect(trustCenterComposeRefusal(refusal(TRUST_CENTER_COMPOSE_NEEDS_ADMIN_MANAGE))).toBe(
            TRUST_CENTER_COMPOSE_NEEDS_ADMIN_MANAGE,
        );
    });

    it('answers null for a reason it does not know, so the page shows the server’s message', () => {
        expect(trustCenterComposeRefusal(refusal(VENDOR_NAME_TAKEN))).toBeNull();
    });

    it('answers null for a reason that is not a string', () => {
        expect(trustCenterComposeRefusal(refusal(42))).toBeNull();
        expect(trustCenterComposeRefusal(refusal({ code: TRUST_CENTER_COMPOSE_NEEDS_ADMIN_MANAGE }))).toBeNull();
    });

    it('answers null for a body that is not a refusal', () => {
        expect(NOT_A_REFUSAL.map(([, body]) => trustCenterComposeRefusal(body))).toEqual(
            NOT_A_REFUSAL.map(() => null),
        );
    });
});
