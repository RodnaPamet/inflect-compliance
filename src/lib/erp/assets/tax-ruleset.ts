/**
 * The dated rules for tax depreciation of fixed assets (Inflect Business
 * P18.1): the largest annual rate each category of assets may use, and when
 * tax depreciation starts and ends.
 *
 * Pure and client-safe. `status` is `NOT_REVIEWED`: the caps are the ones the
 * plan names from article 55 of the Corporate Income Tax Act (ЗКПО), and no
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

export interface AssetTaxRuleset {
    readonly version: string;
    readonly status: 'NOT_REVIEWED' | 'REVIEWED';
    readonly basis: string;
    /** The largest annual rate per category, in basis points (10,000 is 100%). */
    readonly maxAnnualRateBp: Readonly<Record<TaxAssetCategory, number>>;
    /** Categories whose rate follows the asset's legal life, so it must be stated. */
    readonly rateMustBeStated: readonly TaxAssetCategory[];
    readonly startRule: TaxStartRule;
    /** The last month tax depreciation is charged for an asset that is disposed of. */
    readonly endRule: 'THROUGH_DISPOSAL_MONTH';
}

export const ASSET_TAX_RULESET: AssetTaxRuleset = {
    version: 'BG_CITA_ART55/1',
    status: 'NOT_REVIEWED',
    basis: 'ЗКПО, чл. 55',
    // VI is one third a year at most, kept as 33.33% so it never exceeds it.
    maxAnnualRateBp: { I: 400, II: 3000, III: 1000, IV: 5000, V: 2500, VI: 3333, VII: 1500 },
    rateMustBeStated: ['VI'],
    startRule: 'MONTH_IN_SERVICE',
    endRule: 'THROUGH_DISPOSAL_MONTH',
};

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
