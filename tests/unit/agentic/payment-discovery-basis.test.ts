/**
 * What "no agent was found able to pay without a declared limit" rests on.
 *
 * The rule is asked by the monthly evidence and by the governance pack, and its
 * one dangerous direction is COMPLETE: a scan that did not look, read as one
 * that did, turns "nobody checked" into a clean bill. So each way of falling
 * short is asserted on its own, beside the one arrangement that is complete.
 */
import {
    HARNESS_CONTRACT_V2,
    HARNESS_CONTRACT_V3,
    HARNESS_CONTRACT_V4,
    HARNESS_CONTRACT_V6,
} from '@/lib/agentic/harness-contract-rules';
import {
    contractLooksForPaymentClients,
    paymentDiscoveryBasis,
    paymentDiscoveryReasonClauses,
    type PaymentDiscoveryScanner,
} from '@/lib/agentic/payment-discovery-basis';

type Latest = NonNullable<PaymentDiscoveryScanner['latest']>;

const scanner = (scannerAgentId: string, latest: Partial<Latest> | null = {}): PaymentDiscoveryScanner => ({
    scannerAgentId,
    latest:
        latest === null
            ? null
            : {
                  contract: HARNESS_CONTRACT_V4,
                  completeness: 'COMPLETE',
                  sources: [{ kind: 'code', rows: 3 }, { kind: 'aws', rows: 1 }],
                  ...latest,
              },
});
const basis = (scanners: PaymentDiscoveryScanner[], truncated = false) => paymentDiscoveryBasis({ scanners, truncated });

describe('nobody looked', () => {
    it('is NOT_RUN when no scanner holds a trusted key', () => {
        expect(basis([])).toEqual({ state: 'NOT_RUN', reasons: [{ code: 'NO_TRUSTED_SCANNER', scannerAgentId: null }] });
    });

    it('is NOT_RUN when every scanner reported and none of them reads code', () => {
        expect(basis([scanner('s1', { sources: [{ kind: 'aws', rows: 4 }] })])).toEqual({
            state: 'NOT_RUN',
            reasons: [{ code: 'NO_CODE_SOURCE', scannerAgentId: null }],
        });
    });
});

describe('something was meant to look and fell short', () => {
    it.each([
        ['sent no scan', null, 'SCANNER_SILENT'],
        ['its stored sources cannot be re-read', { sources: null }, 'SOURCES_UNREADABLE'],
        ['did not read its sources in full', { completeness: 'INCOMPLETE' as const }, 'SCAN_INCOMPLETE'],
        ['found no agent', { completeness: 'EMPTY' as const }, 'SCAN_EMPTY'],
        ['read a code source holding nothing', { sources: [{ kind: 'code', rows: 0 }, { kind: 'aws', rows: 2 }] }, 'NO_CODE_READ'],
        ['reported under a contract that does not say', { contract: HARNESS_CONTRACT_V3 }, 'CONTRACT_DOES_NOT_LOOK'],
        ['was stored before the contract was kept', { contract: null }, 'CONTRACT_DOES_NOT_LOOK'],
    ])('a scanner that %s makes the basis INCOMPLETE, naming the scanner', (_what, latest, code) => {
        // Beside a scanner that DID look, so one good scan cannot hide the gap.
        const result = basis([scanner('good'), scanner('short', latest)]);
        expect(result.state).toBe('INCOMPLETE');
        expect(result.reasons).toEqual([{ code, scannerAgentId: 'short' }]);
        expect(paymentDiscoveryReasonClauses(result)[0]).toContain('short');
    });

    it('is INCOMPLETE when more scanners are trusted than were read, whatever those read say', () => {
        expect(basis([scanner('good')], true)).toEqual({
            state: 'INCOMPLETE',
            reasons: [{ code: 'SCANNERS_UNREAD', scannerAgentId: null }],
        });
    });

    it('does not hold a scanner that never reads code to this question', () => {
        // Its own sources fell short, but it never claimed to look for payment.
        const other = scanner('cloud', { completeness: 'INCOMPLETE', contract: HARNESS_CONTRACT_V2, sources: [{ kind: 'aws', rows: 0 }] });
        expect(basis([scanner('good'), other]).state).toBe('COMPLETE');
    });
});

describe('every scanner that reads code looked', () => {
    it('is COMPLETE with no reason', () => {
        expect(basis([scanner('s1'), scanner('s2', { contract: HARNESS_CONTRACT_V6 })])).toEqual({ state: 'COMPLETE', reasons: [] });
    });

    it('does not depend on the order the scanners were read in', () => {
        const a = basis([scanner('s2', null), scanner('s1', { contract: null })]);
        const b = basis([scanner('s1', { contract: null }), scanner('s2', null)]);
        expect(a).toEqual(b);
    });
});

it('an id this build does not know is not known to have looked', () => {
    expect(contractLooksForPaymentClients('inflect-agent-harness/99')).toBe(false);
    expect(contractLooksForPaymentClients('toString')).toBe(false);
    expect(contractLooksForPaymentClients(HARNESS_CONTRACT_V4)).toBe(true);
});
