/**
 * What the law gives for a year of income from employment (Inflect Business
 * P32.3). Pure, client-safe.
 *
 * A year without a row here is refused: last year's amounts are never carried
 * into the next. NO ACCOUNTANT HAS REVIEWED THESE FIGURES YET.
 *
 * 2026 was read from НАП's handbook as kik-info.com publishes it (a secondary
 * source): § 3 of the State Budget Act 2026 raised the relief for children for
 * that year alone. 2027 was read from the Personal Income Tax Act in force.
 * The 2027 relief for a child's expenses (чл. 22ж) has no place in any form
 * published yet, so it is not offered.
 */
export interface YearRules {
    readonly code: string;
    readonly taxYear: number;
    readonly incomeTaxBp: number;
    /** Чл. 18, the whole year, the year of onset or expiry included. */
    readonly capacityMinor: number;
    /** Чл. 22в, for one, two, and three or more children. */
    readonly childrenMinor: readonly [number, number, number];
    /** Чл. 22г, for each child. */
    readonly disabledChildMinor: number;
    /**
     * The papers: the forms for 2025 (order ЗМФ-1099 of 28.11.2025) serve
     * income paid after 1 January 2026, in euro, until new ones are approved.
     * Null: nothing published says which form that year takes.
     */
    readonly form: 'ZMF-1099' | null;
    readonly sources: readonly { readonly rule: string; readonly citation: string; readonly url: string }[];
}

const HANDBOOK = 'kik-info.com/danatsi/naruchnik-zddfl/v/2026/';
const ACT = 'kik-info.com/normativna-baza/zakoni/zddfl/';

export const YEAR_RULES: readonly YearRules[] = [
    {
        code: 'BG-YEAR-2026', taxYear: 2026, incomeTaxBp: 1_000, capacityMinor: 404_943, childrenMinor: [306_775, 613_550, 920_325], disabledChildMinor: 613_550, form: 'ZMF-1099',
        sources: [
            { rule: 'capacityMinor', citation: 'НАП handbook 2026, sheet II.II.1: 4 049.43 a year', url: `${HANDBOOK}FISH-II.II.1.php` },
            { rule: 'childrenMinor', citation: 'НАП handbook 2026, sheet II.II.7, after § 3 of the State Budget Act 2026', url: `${HANDBOOK}FISH-II.II.7.php` },
            { rule: 'disabledChildMinor', citation: 'НАП handbook 2026, sheet II.II.8, after § 3 of the State Budget Act 2026', url: `${HANDBOOK}FISH-II.II.8.php` },
            { rule: 'form', citation: 'НАП handbook 2026, sheet V.3: the 2025 forms serve income paid in 2026, in euro', url: `${HANDBOOK}FISH-V.3.php` },
        ],
    },
    {
        code: 'BG-YEAR-2027', taxYear: 2027, incomeTaxBp: 1_000, capacityMinor: 528_000, childrenMinor: [500_000, 1_000_000, 1_500_000], disabledChildMinor: 1_200_000, form: null,
        sources: [
            { rule: 'capacityMinor', citation: 'Personal Income Tax Act art. 18, as amended in State Gazette 110 of 8 December 2026', url: ACT },
            { rule: 'childrenMinor', citation: 'Personal Income Tax Act art. 22v, as amended in State Gazette 110 of 8 December 2026', url: ACT },
            { rule: 'disabledChildMinor', citation: 'Personal Income Tax Act art. 22g, as amended in State Gazette 110 of 8 December 2026', url: ACT },
        ],
    },
];

export const yearRulesOf = (taxYear: number): YearRules | null => YEAR_RULES.find((r) => r.taxYear === taxYear) ?? null;

/** The days of one year's settlement. None moves for a day off. */
export const yearDays = (taxYear: number) => ({
    /** Чл. 49, ал. 4: papers come from 30 November to 31 December. */
    papersFrom: `${taxYear}-11-30`,
    yearEnd: `${taxYear}-12-31`,
    /** Чл. 49, ал. 1, 5 and 6. */
    settleBy: `${taxYear + 1}-01-31`,
    /** Чл. 65, ал. 11, and declaration 6 with code 9. */
    payBy: `${taxYear + 1}-02-25`,
    /** Чл. 73, ал. 4 and 7. */
    statementBy: `${taxYear + 1}-02-28`,
    /** Чл. 73, ал. 9. */
    correctBy: `${taxYear + 1}-09-30`,
});
