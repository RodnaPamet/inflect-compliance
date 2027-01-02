/**
 * The dated corporate tax rules, one set per tax year (Inflect Business P19).
 *
 * Pure and client-safe. `status` is `NOT_REVIEWED`: these are the published
 * rules as read on `retrievedOn`, not an accountant's opinion, and a packet
 * needs a recorded review of the exact set it was built on. A year without a
 * set has no rules and nothing is prepared for it. A corrected rule is a new
 * version, never an edit.
 *
 * Shares are basis points (10,000 is 100%); money is minor units of the
 * year's own currency.
 */
import type { CitExpenseTaxLine } from './contract';
import { CIT_ROWS, type CitRowRule } from './rows';

export interface CitLossRule {
    /** Tax years after the loss in which it may be used. */
    readonly termYears: number;
    /** The most a positive result may be reduced by. */
    readonly capBp: number;
    /** A loss of an earlier year had already expired when these rules came in. */
    readonly oldestYear: number | null;
}

export interface CitRuleset {
    readonly version: string;
    readonly status: 'NOT_REVIEWED' | 'REVIEWED';
    readonly basis: string;
    readonly retrievedOn: string;
    readonly taxYear: number;
    readonly currency: 'EUR' | 'BGN';
    readonly form: {
        readonly number: '1010';
        readonly year: number;
        readonly published: boolean;
        /** The form year the row numbers are taken from. */
        readonly rowNumbersOf: 2024 | 2025;
        /** The form year НАП's file layout is taken from: the newest one published. */
        readonly xmlLayoutOf: 2025;
    };
    readonly rateBp: number;
    readonly losses: CitLossRule;
    /** The rules what is left over is carried into. */
    readonly lossesNextYear: CitLossRule;
    readonly donations: { readonly limit10Bp: number; readonly limit50Bp: number; readonly limit15Bp: number; readonly togetherBp: number };
    /** чл. 43: outside it while average debt is at most so many times average equity. */
    readonly thinCapitalisation: { readonly debtToEquity: number; readonly resultShareBp: number };
    /** чл. 43а: only when net borrowing cost is above the threshold. */
    readonly interestLimit: { readonly thresholdMinor: string; readonly shareBp: number };
    /** Net sales two years before decide a year's advances: none, quarterly, monthly above. */
    readonly nextAdvances: { readonly noneUpToMinor: string; readonly quarterlyUpToMinor: string };
    /** чл. 89, in basis points of the tax and of the advances. */
    readonly advanceInterest: {
        readonly monthlyTaxBp: number; readonly quarterlyTaxBp: number; readonly advancesBp: number; readonly from: string; readonly to: string; readonly days: number;
    };
    /** The largest annual rate of a car, and of an electric one acquired from a year on. */
    readonly cars: { readonly maxRateBp: number; readonly electricMaxRateBp: number | null; readonly electricFrom: string | null };
    /** The rate of each tax on expenses (чл. 216). */
    readonly expenseTaxes: Readonly<Record<CitExpenseTaxLine['kind'], number>>;
    readonly rows: readonly CitRowRule[];
}

const OLD_LOSSES: CitLossRule = { termYears: 5, capBp: 10_000, oldestYear: null };
// ДВ 110/2026 §§ 3, 4 and 48: a loss still in its five years at 31.12.2026 moves to the new term.
const NEW_LOSSES: CitLossRule = { termYears: 10, capBp: 7_000, oldestYear: 2021 };

const COMMON = {
    status: 'NOT_REVIEWED', retrievedOn: '2027-01-02', rateBp: 1_000,
    donations: { limit10Bp: 1_000, limit50Bp: 5_000, limit15Bp: 1_500, togetherBp: 6_500 },
    thinCapitalisation: { debtToEquity: 3, resultShareBp: 7_500 },
    expenseTaxes: { REPRESENTATION: 1_000, SOCIAL_IN_KIND: 1_000, PRIVATE_USE: 300 },
    rows: CIT_ROWS,
} as const;

const EUR_ADVANCES = { noneUpToMinor: '15338756', quarterlyUpToMinor: '153387564' } as const;
const advanceInterest = (year: number) => ({
    monthlyTaxBp: 10_000, quarterlyTaxBp: 7_500, advancesBp: 12_500, from: `${year}-04-16`, to: `${year}-12-31`, days: 260,
});

export const CIT_RULESETS: readonly CitRuleset[] = [
    {
        ...COMMON, version: 'BG_CIT_2025/2', taxYear: 2025, currency: 'BGN',
        basis: 'ЗКПО за 2025 г.; образец 1010, ДВ бр. 22 от 24.02.2026 г. (номерата на редовете са по структурата на файла на НАП за 2025 г.)',
        form: { number: '1010', year: 2025, published: true, rowNumbersOf: 2025, xmlLayoutOf: 2025 },
        losses: OLD_LOSSES, lossesNextYear: OLD_LOSSES,
        // EUR 3,000,000 at the fixed rate.
        interestLimit: { thresholdMinor: '586749000', shareBp: 3_000 },
        nextAdvances: { noneUpToMinor: '30000000', quarterlyUpToMinor: '300000000' },
        advanceInterest: advanceInterest(2025), cars: { maxRateBp: 2_500, electricMaxRateBp: null, electricFrom: null },
    },
    {
        ...COMMON, version: 'BG_CIT_2026/2', taxYear: 2026, currency: 'EUR',
        basis: 'ЗКПО за 2026 г.; образец 1010 за 2026 г. не е публикуван, номерата на редовете са от образеца за 2025 г.',
        form: { number: '1010', year: 2026, published: false, rowNumbersOf: 2025, xmlLayoutOf: 2025 },
        losses: OLD_LOSSES, lossesNextYear: NEW_LOSSES,
        interestLimit: { thresholdMinor: '300000000', shareBp: 3_000 }, nextAdvances: EUR_ADVANCES,
        advanceInterest: advanceInterest(2026), cars: { maxRateBp: 2_500, electricMaxRateBp: 5_000, electricFrom: '2026-01-01' },
    },
    {
        ...COMMON, version: 'BG_CIT_2027/2', taxYear: 2027, currency: 'EUR',
        basis: 'ЗКПО, изм. ДВ бр. 110 от 08.12.2026 г.; образец 1010 за 2027 г. не е публикуван; данъкът върху свръхпечалбата (§ 52) не е включен',
        form: { number: '1010', year: 2027, published: false, rowNumbersOf: 2025, xmlLayoutOf: 2025 },
        losses: NEW_LOSSES, lossesNextYear: NEW_LOSSES,
        // § 16: the private use of a company car goes from 3% to 7%.
        expenseTaxes: { REPRESENTATION: 1_000, SOCIAL_IN_KIND: 1_000, PRIVATE_USE: 700 },
        interestLimit: { thresholdMinor: '300000000', shareBp: 3_000 }, nextAdvances: EUR_ADVANCES,
        advanceInterest: advanceInterest(2027), cars: { maxRateBp: 2_500, electricMaxRateBp: 5_000, electricFrom: '2026-01-01' },
    },
];

export function citRulesetFor(taxYear: number): CitRuleset | null {
    return CIT_RULESETS.find((r) => r.taxYear === taxYear) ?? null;
}
