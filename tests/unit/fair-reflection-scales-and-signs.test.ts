/**
 * The FAIR calibration panel's plain-language reflections at the upper
 * ends of the 1–10 scales, for a negative probability, for a frequency
 * above once a year, and for the two secondary-loss ranges; plus the
 * warning a negative TEF raises on its own.
 */
import {
    reflectFairInput,
    reflectProbability,
    probabilityPhrase,
    reflectTriple,
    validateFairInputs,
    type FairPointValues,
} from '@/lib/fair-calibration';

const EMPTY: FairPointValues = {
    contactFrequency: null,
    probabilityOfAction: null,
    threatEventFrequency: null,
    threatCapability: null,
    controlStrength: null,
    vulnerabilityProbability: null,
    productivityLoss: null,
    responseCost: null,
    replacementCost: null,
    primaryLossMagnitude: null,
    secondaryLossEventFrequency: null,
    secondaryLossMagnitude: null,
};

describe('a negative probability', () => {
    it('is its own phrase kind, not a 1-in-N chance', () => {
        expect(probabilityPhrase(-0.2)).toEqual({ kind: 'negative' });
    });

    it('reads as a reminder that probabilities live on 0..1', () => {
        expect(reflectProbability(-0.2)).toBe('negative — probabilities live on 0..1');
    });
});

describe('reflectFairInput at the top of each scale', () => {
    it('a TEF of once a year or more reads as an event that occurs', () => {
        expect(reflectFairInput('threatEventFrequency', 2)).toBe('a threat event occurs about 2× per year');
    });

    it.each([
        [9, 'threat skill 9/10 — nation-state / top-percentile attacker'],
        [6, 'threat skill 6/10 — capable, resourced attacker'],
    ])('threat capability %d reads as its attacker class', (value, sentence) => {
        expect(reflectFairInput('threatCapability', value)).toBe(sentence);
    });

    it.each([
        [8, 'controls resist 8/10 — hardened, defence-in-depth'],
        [5, 'controls resist 5/10 — solid baseline controls'],
    ])('control strength %d reads as its control class', (value, sentence) => {
        expect(reflectFairInput('controlStrength', value)).toBe(sentence);
    });
});

describe('validateFairInputs on a negative TEF', () => {
    it('raises negativeTef and nothing about contact frequency', () => {
        const warnings = validateFairInputs({ ...EMPTY, threatEventFrequency: -1 });
        expect(warnings.map((w) => w.code)).toEqual(['negativeTef']);
        expect(warnings[0]).toMatchObject({ field: 'threatEventFrequency', message: 'TEF cannot be negative' });
    });
});

describe('reflectTriple for the secondary-loss factors', () => {
    it('reflects a likely SLEF as the share of primary events secondary losses follow', () => {
        expect(reflectTriple('slef', { min: 0.1, mode: 0.25, max: 0.4 })).toBe(
            'most likely: secondary losses follow a 1-in-4 chance (25%) of primary events',
        );
    });

    it('reflects a likely SLM in compact currency, with the spread call-out on a wide range', () => {
        expect(reflectTriple('slm', { min: 1000, mode: 25000, max: 100000 })).toBe(
            "most likely: each secondary fallout costs €25K — that's a ~100× spread; anchor it with a reference event",
        );
    });
});
