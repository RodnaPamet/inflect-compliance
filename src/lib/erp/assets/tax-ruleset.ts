/**
 * The dated rules for tax depreciation of fixed assets (Inflect Business
 * P18.1): the largest annual rate each category of assets may use, when tax
 * depreciation starts and ends, the value from which an asset is one for tax,
 * and the two rates above a category's own (P35.3).
 *
 * Pure and client-safe. `status` is `NOT_REVIEWED`: the caps are the ones the
 * law names in articles 50 and 55 of the Corporate Income Tax Act (ЗКПО), and no
 * accountant has confirmed them or the start and end rules below. Tax lines
 * are stored for the annual computation (P19) and never posted to the ledger.
 * A new year or a corrected rule is a new version here, never an edit: a
 * schedule keeps the version it was written under.
 *
 * @module lib/erp/assets/tax-ruleset
 */

export const TAX_ASSET_CATEGORIES = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'] as const;
export type TaxAssetCategory = (typeof TAX_ASSET_CATEGORIES)[number];

/** Which month the first tax charge belongs to. */
export type TaxStartRule = 'MONTH_IN_SERVICE' | 'MONTH_AFTER_IN_SERVICE';

/**
 * The rule a rate is taken under. `AI_DOUBLE` is the double rate of new
 * servers and systems for artificial intelligence in 2027 to 2029;
 * `ELECTRIC_CAR` the higher rate of an electric car.
 */
export const ASSET_TAX_REGIMES = ['ORDINARY', 'AI_DOUBLE', 'ELECTRIC_CAR'] as const;
export type AssetTaxRegime = (typeof ASSET_TAX_REGIMES)[number];
export const isAssetTaxRegime = (value: unknown): value is AssetTaxRegime => (ASSET_TAX_REGIMES as readonly unknown[]).includes(value);

export interface AssetTaxRuleset {
    readonly version: string;
    readonly status: 'NOT_REVIEWED' | 'REVIEWED';
    readonly basis: string;
    /** The largest annual rate per category, in basis points (10,000 is 100%). */
    readonly maxAnnualRateBp: Readonly<Record<TaxAssetCategory, number>>;
    /** Categories whose rate follows the asset's legal life, so it must be stated. */
    readonly rateMustBeStated: readonly TaxAssetCategory[];
    readonly startRule: TaxStartRule;
    /**
     * The last month of tax depreciation of an asset that is disposed of. The
     * register charges whole months before a disposal, so the returns move the
     * month's own charge to the tax value (`taxPlanAfterDisposal`).
     */
    readonly endRule: 'MONTH_BEFORE_DISPOSAL';
    /** From what value a purchase is a tax asset, by the day it was acquired. Newest first. */
    readonly assetFrom: ReadonlyArray<{ readonly acquiredFrom: string; readonly valueMinor: number }>;
    /** Acquired and in use from a day on: twice the category's rate, never above 100%, through one last month. */
    readonly aiDouble: { readonly from: string; readonly throughPeriod: string };
    /** A car of its category acquired from a day on. */
    readonly electricCar: { readonly category: TaxAssetCategory; readonly from: string; readonly maxAnnualRateBp: number };
}

export const ASSET_TAX_RULESET: AssetTaxRuleset = {
    version: 'BG_CITA_ART55/2',
    status: 'NOT_REVIEWED',
    basis: 'ЗКПО, чл. 50, 55, 58 и 60',
    // VI is one third a year at most, kept as 33.33% so it never exceeds it.
    maxAnnualRateBp: { I: 400, II: 3000, III: 1000, IV: 5000, V: 2500, VI: 3333, VII: 1500 },
    rateMustBeStated: ['VI'],
    startRule: 'MONTH_IN_SERVICE',
    endRule: 'MONTH_BEFORE_DISPOSAL',
    assetFrom: [
        { acquiredFrom: '2027-01-01', valueMinor: 100_000 },
        { acquiredFrom: '1900-01-01', valueMinor: 35_790 },
    ],
    aiDouble: { from: '2027-01-01', throughPeriod: '2029-12' },
    electricCar: { category: 'V', from: '2026-01-01', maxAnnualRateBp: 5000 },
};

/**
 * What a disposal does to an asset's tax plan (чл. 60). It ends at the start of
 * the month of the disposal (ал. 2), unless the books had written the asset off
 * in full: then it goes on until tax has too (ал. 3, т. 1 и ал. 4).
 */
export function taxPlanAfterDisposal(d: { readonly carryingMinor: number; readonly taxCarryingMinor: number }): 'ENDS' | 'GOES_ON' {
    return d.carryingMinor === 0 && d.taxCarryingMinor > 0 ? 'GOES_ON' : 'ENDS';
}

/** The value from which something acquired that day is an asset for tax. The books' own threshold may be lower. */
export function taxAssetFromMinor(acquiredOn: string, ruleset: AssetTaxRuleset = ASSET_TAX_RULESET): number {
    return (ruleset.assetFrom.find((x) => acquiredOn >= x.acquiredFrom) ?? ruleset.assetFrom[ruleset.assetFrom.length - 1]).valueMinor;
}

export function isTaxAssetCategory(value: unknown): value is TaxAssetCategory {
    return (TAX_ASSET_CATEGORIES as readonly unknown[]).includes(value);
}

export type TaxRateDecision = { readonly rateBp: number } | { readonly refused: 'RATE_REQUIRED' | 'RATE_INVALID' | 'RATE_ABOVE_CAP'; readonly capBp: number };

/**
 * The annual rate an asset of a category uses: the one stated, else the
 * category's cap. A rate above the cap is refused, never lowered to it.
 */
export function taxRateFor(category: TaxAssetCategory, statedBp: number | null, ruleset: AssetTaxRuleset = ASSET_TAX_RULESET): TaxRateDecision {
    const capBp = ruleset.maxAnnualRateBp[category];
    if (statedBp === null) {
        return ruleset.rateMustBeStated.includes(category) ? { refused: 'RATE_REQUIRED', capBp } : { rateBp: capBp };
    }
    if (!Number.isInteger(statedBp) || statedBp < 1) return { refused: 'RATE_INVALID', capBp };
    if (statedBp > capBp) return { refused: 'RATE_ABOVE_CAP', capBp };
    return { rateBp: statedBp };
}

export interface TaxTermsInput {
    readonly category: TaxAssetCategory;
    readonly statedBp: number | null;
    readonly regime: AssetTaxRegime;
    readonly acquiredOn: string;
    readonly inServiceOn: string;
    /** The first month this register charges. */
    readonly firstPeriod: string;
}
/** The rate, and where a rule ends, the last month of it and the rate after. */
export interface TaxTerms {
    readonly regime: AssetTaxRegime;
    readonly rateBp: number;
    readonly throughPeriod: string | null;
    readonly laterRateBp: number | null;
}
export type TaxTermsDecision = TaxTerms | { readonly refused: 'RATE_REQUIRED' | 'RATE_INVALID' | 'RATE_ABOVE_CAP' | 'REGIME_NOT_FOR_IT'; readonly capBp: number };

/** The largest rate under a rule, or null when the asset is not one the rule is for. */
export function regimeCapBp(regime: AssetTaxRegime, a: Pick<TaxTermsInput, 'category' | 'acquiredOn' | 'inServiceOn' | 'firstPeriod'>, ruleset: AssetTaxRuleset = ASSET_TAX_RULESET): number | null {
    const own = ruleset.maxAnnualRateBp[a.category];
    if (regime === 'ORDINARY') return own;
    if (regime === 'ELECTRIC_CAR') return a.category === ruleset.electricCar.category && a.acquiredOn >= ruleset.electricCar.from ? ruleset.electricCar.maxAnnualRateBp : null;
    const { from, throughPeriod } = ruleset.aiDouble;
    return a.acquiredOn >= from && a.inServiceOn >= from && a.firstPeriod <= throughPeriod ? Math.min(10_000, own * 2) : null;
}

/** The rate an asset is written off at, under the rule a person named for it. */
export function taxTermsFor(a: TaxTermsInput, ruleset: AssetTaxRuleset = ASSET_TAX_RULESET): TaxTermsDecision {
    const own = ruleset.maxAnnualRateBp[a.category];
    const capBp = regimeCapBp(a.regime, a, ruleset);
    if (capBp === null) return { refused: 'REGIME_NOT_FOR_IT', capBp: own };
    const rate = taxRateFor(a.category, a.statedBp, { ...ruleset, maxAnnualRateBp: { ...ruleset.maxAnnualRateBp, [a.category]: capBp } });
    if ('refused' in rate) return rate;
    // A rate the category allows anyway has nothing to fall back to.
    const falls = a.regime === 'AI_DOUBLE' && rate.rateBp > own;
    return { regime: a.regime, rateBp: rate.rateBp, throughPeriod: falls ? ruleset.aiDouble.throughPeriod : null, laterRateBp: falls ? own : null };
}
