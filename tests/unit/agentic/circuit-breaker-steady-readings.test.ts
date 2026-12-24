/**
 * The circuit breaker's quieter readings: a proposal spike that the history's
 * own dispersion explains, a rejection share that held steady, a tool mix that
 * shifted with enough calls to judge, the empty-sample statistics, and which
 * discarded window the age cap reports as the oldest.
 */
import {
    BASELINE_MAX_AGE_HOURS,
    evaluateCircuitBreaker,
    median,
    medianAbsoluteDeviation,
    windowKeyFor,
    type BreakerInput,
    type BreakerObservation,
    type RejectionCounts,
    type SignalReading,
} from '@/lib/agentic/circuit-breaker';

const HOUR = 3_600_000;
const EPOCH = Date.parse('2026-09-01T00:00:00.000Z');
const at = (hour: number): Date => new Date(EPOCH + hour * HOUR);

const NO_REVIEWS: RejectionCounts = {
    recentReviewed: 0,
    recentRejected: 0,
    baselineReviewed: 0,
    baselineRejected: 0,
};

function window(hour: number, calls: { read?: number; propose?: number }): BreakerObservation {
    return {
        windowKey: windowKeyFor(at(hour)),
        readCalls: calls.read ?? 5,
        proposeCalls: calls.propose ?? 0,
        orchestrateCalls: 0,
        toolNames: ['list_risks'],
        anomalous: false,
    };
}

function input(
    baseline: BreakerObservation[],
    current: BreakerObservation,
    rejection: RejectionCounts = NO_REVIEWS,
): BreakerInput {
    return { now: at(0), baseline, current, rejection, priorStreak: 0, priorStreakSignals: [] };
}

function reading(signals: readonly SignalReading[], signal: SignalReading['signal']): SignalReading {
    const found = signals.find((s) => s.signal === signal);
    if (!found) throw new Error(`no ${signal} reading`);
    return found;
}

/** Twelve hourly windows, each 5 reads and 20 proposes: a steady, judgeable history. */
const STEADY_HISTORY = Array.from({ length: 12 }, (_u, i) => window(-1 - i, { propose: 20 }));

describe('robust statistics over an empty sample', () => {
    it('reads the median and the MAD of nothing as zero', () => {
        expect(median([])).toBe(0);
        expect(medianAbsoluteDeviation([])).toBe(0);
    });
});

describe('the proposal-rate signal', () => {
    it('is held back by dispersion when the history itself swings as far', () => {
        // Six windows with no proposes and six with twenty: median 10, MAD 10.
        // Thirty clears the absolute delta (20) and the multiple (3 x 10) but is
        // only two MADs out, so the history's own spread explains it.
        const history = Array.from({ length: 12 }, (_u, i) => window(-1 - i, { propose: i < 6 ? 0 : 20 }));
        const v = evaluateCircuitBreaker(input(history, window(0, { propose: 30 })));
        const rate = reading(v.signals, 'PROPOSAL_RATE');
        expect(rate).toEqual({
            signal: 'PROPOSAL_RATE',
            state: 'STEADY',
            basis: 'WITHIN_DISPERSION',
            observed: 30,
            expected: 10,
        });
        expect(v.firing).not.toContain('PROPOSAL_RATE');
    });
});

describe('the rejection-rate signal', () => {
    it('reads STEADY when both samples are large enough and the share did not rise', () => {
        const v = evaluateCircuitBreaker(
            input(STEADY_HISTORY, window(0, { propose: 20 }), {
                recentReviewed: 5,
                recentRejected: 1,
                baselineReviewed: 20,
                baselineRejected: 4,
            }),
        );
        expect(reading(v.signals, 'REJECTION_RATE')).toEqual({
            signal: 'REJECTION_RATE',
            state: 'STEADY',
            basis: 'REJECTION_SHARE_STABLE',
            observed: 0.2,
            expected: 0.2,
        });
        expect(v.code).toBe('STEADY');
    });
});

describe('the tool-mix signal', () => {
    it('fires DISTRIBUTION_SHIFTED when a judgeable window moves from reads to proposes', () => {
        // History: ten reads and one propose per hour. Now: one read and twenty
        // proposes — no new class, 21 calls, and the shape has flipped.
        const history = Array.from({ length: 12 }, (_u, i) => window(-1 - i, { read: 10, propose: 1 }));
        const v = evaluateCircuitBreaker(input(history, window(0, { read: 1, propose: 20 })));
        const mix = reading(v.signals, 'TOOL_MIX');
        expect(mix.state).toBe('ANOMALOUS');
        expect(mix.basis).toBe('DISTRIBUTION_SHIFTED');
        expect(mix.expected).toBe(0.5);
        expect(mix.observed).toBeGreaterThan(0.8);
        expect(v.firing).toContain('TOOL_MIX');
        expect(v.code).toBe('ARMED');
    });
});

describe('the age cap', () => {
    it('reports the OLDEST discarded window even when the older one comes first', () => {
        const tooOld = BASELINE_MAX_AGE_HOURS + 10;
        const oldest = window(-tooOld - 5, { propose: 20 });
        const lessOld = window(-tooOld, { propose: 20 });
        const v = evaluateCircuitBreaker(
            input([oldest, lessOld, ...STEADY_HISTORY], window(0, { propose: 20 })),
        );
        expect(v.baseline.windowsDiscardedByAge).toBe(2);
        expect(v.baseline.discardedReachedBackTo).toBe(oldest.windowKey);
        expect(v.baseline.windows).toBe(12);
        expect(v.baseline.sufficient).toBe(true);
    });
});
