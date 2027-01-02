/**
 * The national payroll rules, by service month (Inflect Business P23.1). Pure.
 *
 * A shipped rule set is never edited: an approval names its hash, and a month
 * reopened later must give the same figures. A change in the law is a new rule
 * set with its own code and months. A month no set covers has no rules, and
 * the run is refused: last year's figures are never carried into a new year.
 *
 * NO ACCOUNTANT HAS REVIEWED THESE FIGURES YET. They were read from the
 * sources each rule names. A run needs a recorded approval of the exact hash.
 *
 * Labour categories I and II have no schedule here, because no approved
 * source for their whole split was found: those people are isolated.
 *
 * @module lib/erp/payroll/rulesets
 */
import { ACCIDENT_BP_2027, activityDivision } from './accident-rates';
import { isServiceMonth } from './deadlines';
import { publishedFloorsFor } from './insurance-floors';
import type { FundRate, LabourCategory, PayrollEmployerProfile, PayrollEngine, PayrollRuleset, PensionCohort, RuleSource } from './types';

const BUDGET_ACT = 'State Social Security Budget Act 2026, State Gazette 68 of 28 July 2026';
const NOI_BASES = 'www.noi.bg/dohod01082026/';
const NRA_SPLIT = 'kik-info.com/trz/naruchnik-osiguriavane/v/2026/FISH-I.I.7.1.php';
const AUGUST_CHANGES = 'kik-info.com/novini/novini-i-akcenti/Ot-01082026-Osigurovki-MOD-TZPB-bolnichni.208156.php';
const PAY_ORDINANCE = 'kik-info.com/normativna-baza/naredbi/nsorz/';
const OVERTIME_ARTICLE = 'trudipravo.bg/izbrani-statii/zaplashtane-i-otchitane-na-izvanredniya-trud/';

const source = (rule: string, citation: string, url: string): RuleSource => ({ rule, citation, url });

const SOURCES: readonly RuleSource[] = [
    source('minimumWageMinor', 'Council of Ministers Decree 243 of 13 November 2025, State Gazette 98 of 18 November 2025', 'trudipravo.bg/?p=138484'),
    source('maximumBaseMinor', BUDGET_ACT, NOI_BASES),
    source('selfInsuredMinimumMinor', BUDGET_ACT, NOI_BASES),
    source('schedules', 'NRA insurance guide 2026, contributions for employees and their split', NRA_SPLIT),
    source('schedules', 'State social insurance rates by category and birth year', NOI_BASES),
    source('schedules', 'Universal pension fund split, 2.8% employer and 2.2% employee (secondary source)', 'trudovi-prava.bg/prava/osigurovki/'),
    source('roundedTogether', 'Ordinance H-13 of 17 December 2019, paragraph 2: state insurance is one contribution for each side, without work accident', 'nssi.bg/wp-content/uploads/naredba_N_13.pdf'),
    source('healthEmployerBp', 'NRA, health insurance contributions, ordinary employer case', 'nra.bg/wps/portal/nra/osiguryavane/zdravno-osiguryavane/razmer-osiguritelni-vnoski'),
    source('healthEmployeeBp', 'NRA, health insurance contributions, ordinary employer case', 'nra.bg/wps/portal/nra/osiguryavane/zdravno-osiguryavane/razmer-osiguritelni-vnoski'),
    source('unpaidLeaveHealthBp', 'Health contribution in unpaid leave, 8% of half the self-insured minimum', AUGUST_CHANGES),
    source('sicknessHealth', 'NRA insurance guide 2026, health contributions during incapacity for work', 'kik-info.com/trz/naruchnik-osiguriavane/v/2026/FISH-II.4.6.php'),
    source('incomeTaxBp', 'NRA, advance tax on employment income', 'nra.bg/wps/portal/nra/taxes/godishen-danak-varhu-dohdite/avansov-danak-varhu-dohodite'),
    source('employerSickDays', 'NOI, employer duties for short-term benefits, Social Insurance Code art. 40', 'www.noi.bg/osiguriteli/protseduri-za-izpylnenie-na-zakonovi-zadyljeniya/izpylnenie-zakonovi-zadyljenie-okp/'),
    source('employerSickPayBp', 'NOI, employer duties for short-term benefits, Social Insurance Code art. 40', 'www.noi.bg/osiguriteli/protseduri-za-izpylnenie-na-zakonovi-zadyljeniya/izpylnenie-zakonovi-zadyljenie-okp/'),
    source('insuranceFloor', 'NRA insurance guide 2026, minimum insurable income and its proration', 'kik-info.com/trz/naruchnik-osiguriavane/v/2026/FISH-I.I.8.1.php'),
    source('minimumOvertimeBp', 'Labour Code art. 262, 50% on a working day', OVERTIME_ARTICLE),
    source('minimumHolidayBp', 'Labour Code art. 264, work on a public holiday', OVERTIME_ARTICLE),
    source('minimumNightPerHourMilli', 'Ordinance on the structure and organisation of wages art. 8, 0.15% of the minimum wage an hour', PAY_ORDINANCE),
    source('leaveBase', 'Ordinance on the structure and organisation of wages art. 17 and 18', PAY_ORDINANCE),
    source('workAccidentMinBp', 'Work accident and occupational disease rates by activity, 0.4% to 1.1%', AUGUST_CHANGES),
    source('workAccidentMaxBp', 'Work accident and occupational disease rates by activity, 0.4% to 1.1%', AUGUST_CHANGES),
];

// ─── 2027 ─────────────────────────────────────────────────────────────────

/** One act in the State Gazette's own web edition. */
const gazette = (id: number) => `dv.parliament.bg/DVWeb/showMaterialDV.jsp?idMat=${id}`;
const WAGE_2027 = 'Council of Ministers Decree 235 of 29 October 2026, State Gazette 100 of 3 November 2026';
const SOCIAL_2027 = 'State Social Security Budget Act 2027, State Gazette 115 of 22 December 2026';
const HEALTH_2027 = 'National Health Insurance Fund Budget Act 2027, State Gazette 115 of 22 December 2026, art. 2';
const INCOME_TAX_2027 = 'Act amending the Personal Income Tax Act, State Gazette 110 of 8 December 2026';
const CORPORATE_TAX_2027 = 'Act amending the Corporate Income Tax Act, State Gazette 110 of 8 December 2026';
const OVERVIEW_2027 = 'kik-info.com/novini/novini-i-akcenti/2027-Osigurovki-MRZ-MOD-TZPB-bolnichni-oblekcheniya.209049.php';
const SOCIAL_CODE = 'www.noi.bg/wp-content/uploads/KCO-7.pdf';

/** Rules 2027 changed or read again. Every other rule keeps the source it had. */
const SOURCES_2027: readonly RuleSource[] = [
    source('minimumWageMinor', WAGE_2027, gazette(247238)),
    source('minimumWageMinor', 'Labour Code, as amended in State Gazette 89 of 29 September 2026: the minimum is of the basic pay', gazette(246111)),
    source('minimumHourlyMinor', WAGE_2027, gazette(247238)),
    source('maximumBaseMinor', `${SOCIAL_2027}, art. 9`, gazette(248405)),
    source('selfInsuredMinimumMinor', `${SOCIAL_2027}, art. 9`, gazette(248405)),
    source('schedules', 'Social Insurance Code art. 6 and 157: rates and their split, unchanged for 2027', SOCIAL_CODE),
    source('schedules', 'Overview of the 2027 rates and their split by fund (secondary source)', OVERVIEW_2027),
    source('healthEmployerBp', HEALTH_2027, gazette(248406)),
    source('healthEmployeeBp', HEALTH_2027, gazette(248406)),
    source('unpaidLeaveHealthBp', 'Health contribution in unpaid leave, 8% of half the self-insured minimum: 26.40 a month in 2027', OVERVIEW_2027),
    source('sicknessHealth', 'Employer health contribution in sickness, 4.8% of the self-insured minimum: 31.68 a month in 2027', OVERVIEW_2027),
    source('employerSickDays', 'Social Insurance Code art. 40(5): the first two working days', SOCIAL_CODE),
    source('employerSickPayBp', 'Social Insurance Code art. 40(5): 70% of the average day, and never less than 70% of the agreed day', SOCIAL_CODE),
    source('accidentBpByDivision', `${SOCIAL_2027}, art. 14 and annex 2, by КИД-2025`, gazette(248405)),
    source('accidentBpByDivision', 'Table of annex 2 for 2027 (secondary source)', 'kik-info.com/spravochnik/tzpb.php'),
    source('childRelief', `${INCOME_TAX_2027}, paragraph 5: new art. 22g1`, gazette(247995)),
    source('reducedCapacityReliefMinor', `${INCOME_TAX_2027}, paragraph 1: art. 18(2)`, gazette(247995)),
    source('foodVouchers', `${CORPORATE_TAX_2027}, paragraphs 14, 51, 53 and 54`, gazette(248012)),
    source('foodVouchers', 'Overview of the 2027 rules: 7% on the part above 102.26, and at most 200 a month (secondary source)', OVERVIEW_2027),
];

const sourcesOf2027 = (): readonly RuleSource[] => {
    const again = new Set(SOURCES_2027.map((s) => s.rule));
    return [...SOURCES_2027, ...SOURCES.filter((s) => !again.has(s.rule))];
};

const rate = (fund: FundRate['fund'], employerBp: number, employeeBp: number): FundRate => ({ fund, employerBp, employeeBp });

const SICKNESS_MATERNITY = rate('SICKNESS_MATERNITY', 210, 140);
const UNEMPLOYMENT = rate('UNEMPLOYMENT', 60, 40);
const HEALTH = rate('HEALTH', 480, 320);

/** The key of a schedule in a rule set. */
export function scheduleKey(category: LabourCategory, cohort: PensionCohort): string {
    return `${category}:${cohort}`;
}

const SCHEDULES_2026: PayrollRuleset['schedules'] = {
    [scheduleKey('III', 'BORN_FROM_1960')]: [
        rate('PENSIONS', 822, 658),
        SICKNESS_MATERNITY,
        UNEMPLOYMENT,
        rate('UNIVERSAL_PENSION', 280, 220),
        HEALTH,
    ],
    [scheduleKey('III', 'BORN_BEFORE_1960')]: [rate('PENSIONS', 1102, 878), SICKNESS_MATERNITY, UNEMPLOYMENT, HEALTH],
};

const RULES_2026: Omit<PayrollRuleset, 'code' | 'validFrom' | 'validTo' | 'maximumBaseMinor' | 'selfInsuredMinimumMinor'> = {
    currency: 'EUR',
    minimumWageMinor: 62_020,
    incomeTaxBp: 1_000,
    employerSickDays: 2,
    employerSickPayBp: 7_000,
    healthEmployerBp: 480,
    healthEmployeeBp: 320,
    unpaidLeaveHealthBp: 800,
    schedules: SCHEDULES_2026,
    roundedTogether: ['PENSIONS', 'SICKNESS_MATERNITY', 'UNEMPLOYMENT'],
    minimumOvertimeBp: 5_000,
    minimumHolidayBp: 10_000,
    minimumNightPerHourMilli: 93_030,
    workAccidentMinBp: 40,
    workAccidentMaxBp: 110,
    rounding: 'HALF_UP_CENT/1',
    sources: SOURCES,
};

/**
 * January 2027. The readings an accountant still has to confirm: the 7% is on
 * the part of the vouchers above the untaxed amount; no contributions are due
 * on them; the relief for a child with a disability is added for each such
 * child; and the reliefs start with the work of January, so December's pay
 * that is paid in January has none.
 */
const RULES_2027: PayrollRuleset = {
    ...RULES_2026,
    code: 'BG-2027-01',
    engine: 'payroll-engine/2',
    validFrom: '2027-01',
    validTo: '2027-12',
    minimumWageMinor: 66_000,
    minimumHourlyMinor: 398,
    maximumBaseMinor: 240_000,
    selfInsuredMinimumMinor: 66_000,
    minimumNightPerHourMilli: 99_000,
    accidentBpByDivision: ACCIDENT_BP_2027,
    childRelief: { byChildrenMinor: [41_666, 83_333, 125_000], disabledChildMinor: 100_000 },
    reducedCapacityReliefMinor: 44_000,
    foodVouchers: { untaxedMinor: 10_226, maximumMinor: 20_000, taxBp: 700 },
    sources: sourcesOf2027(),
};

const INCOME_TAX_ACT = 'kik-info.com/normativna-baza/zakoni/zddfl/';
const LABOUR_CODE = 'kik-info.com/normativna-baza/kodeksi/kt/';
const SOURCES_2027_R2: readonly RuleSource[] = [
    source('minimumOvertimeBp', 'Labour Code art. 262(1), point 1: 50% on a working day', LABOUR_CODE),
    source('minimumRestDayOvertimeBp', 'Labour Code art. 262(1), point 2: 75% on a day of rest', LABOUR_CODE),
    source('minimumHolidayBp', 'Labour Code art. 262(1), point 3, and art. 264: a public holiday pays at least double, overtime or not', LABOUR_CODE),
    source('employerSickPayUntaxed', 'Income Taxes on Natural Persons Act art. 24(2), point 14: benefits under part one of the Social Security Code, those the employer pays under its art. 40(5) too, are not taxable income', INCOME_TAX_ACT),
    source('leaveBase', 'Labour Code art. 177 and 224; Ordinance on the structure and organisation of wages art. 17, 18 and 19(2)', PAY_ORDINANCE),
];

/**
 * 2027 read again (P32.3): the same figures, with the overtime rate of each
 * kind of day and leave pay by the ordinance. It is a revision of its own and
 * not an edit, because a review names a hash and a reviewed one must not move.
 */
const RULES_2027_R2: PayrollRuleset = {
    ...RULES_2027,
    code: 'BG-2027-01-R2',
    engine: 'payroll-engine/3',
    minimumRestDayOvertimeBp: 7_500,
    employerSickPayUntaxed: true,
    sources: [...SOURCES_2027_R2, ...RULES_2027.sources.filter((s) => !SOURCES_2027_R2.some((again) => again.rule === s.rule))],
};

/** Rule sets another one took the place of before any month was paid by them. Kept as they were reviewed, and no month uses them. */
export const REPLACED_RULESETS: readonly PayrollRuleset[] = [RULES_2027];

/** Every rule set a month is worked out by, oldest first. */
export const PAYROLL_RULESETS: readonly PayrollRuleset[] = [
    { code: 'BG-2026-01', validFrom: '2026-01', validTo: '2026-07', maximumBaseMinor: 211_164, selfInsuredMinimumMinor: 55_066, ...RULES_2026 },
    { code: 'BG-2026-08', validFrom: '2026-08', validTo: '2026-12', maximumBaseMinor: 230_000, selfInsuredMinimumMinor: 62_020, ...RULES_2026 },
    RULES_2027_R2,
];

/** The calculation a rule set's months are worked out with. */
export function payrollEngineOf(ruleset: Pick<PayrollRuleset, 'engine'>): PayrollEngine {
    return ruleset.engine ?? 'payroll-engine/1';
}

/** Whether a rule set covers a service month. */
export function rulesetCovers(ruleset: Pick<PayrollRuleset, 'validFrom' | 'validTo'>, periodCode: string): boolean {
    return isServiceMonth(periodCode) && ruleset.validFrom <= periodCode && periodCode <= ruleset.validTo;
}

/**
 * The rules of a service month (`YYYY-MM`), or null when none cover it. The
 * newest set that covers it: a law that changes in the middle of a year adds a
 * set from its own month, and the one before it is not touched.
 */
export function rulesetForPeriod(periodCode: string): PayrollRuleset | null {
    return PAYROLL_RULESETS.findLast((r) => rulesetCovers(r, periodCode)) ?? null;
}

/** A shipped rule set by its code. */
export function rulesetByCode(code: string): PayrollRuleset | null {
    return [...PAYROLL_RULESETS, ...REPLACED_RULESETS].find((r) => r.code === code) ?? null;
}

export const EMPLOYER_PROFILE_PROBLEMS = [
    'ACTIVITY_CODE_MISSING',
    'ACTIVITY_CODE_NOT_KID_2025',
    'WORK_ACCIDENT_RATE_OUT_OF_RANGE',
    'WORK_ACCIDENT_RATE_NOT_OF_ACTIVITY',
    'FLOORS_MISSING',
    'FLOOR_GROUP_UNKNOWN',
    'FLOOR_BELOW_MINIMUM_WAGE',
    'FLOOR_BELOW_PUBLISHED',
    'FLOOR_ABOVE_MAXIMUM_BASE',
    'OVERTIME_BELOW_MINIMUM',
    'HOLIDAY_BELOW_MINIMUM',
    'NIGHT_BELOW_MINIMUM',
] as const;
export type EmployerProfileProblem = (typeof EMPLOYER_PROFILE_PROBLEMS)[number];

const wholeAtLeast = (value: number, least: number) => Number.isSafeInteger(value) && value >= least;

/**
 * The accident rate the month's rules give an activity code; null where they
 * list none, and `NO_SUCH_ACTIVITY` for a code whose division they do not know.
 */
export function accidentRateOf(activityCode: string, ruleset: Pick<PayrollRuleset, 'accidentBpByDivision'>): number | 'NO_SUCH_ACTIVITY' | null {
    const rates = ruleset.accidentBpByDivision;
    if (rates === undefined) return null;
    const division = activityDivision(activityCode);
    return division !== null && Object.hasOwn(rates, division) ? rates[division] : 'NO_SUCH_ACTIVITY';
}

/** 2026's months were reviewed and paid before the published minimums were held here, so a profile approved for them keeps calculating. */
const BEFORE_PUBLISHED_FLOORS: readonly PayrollEngine[] = ['payroll-engine/1', 'payroll-engine/2'];
const holdsPublishedFloors = (ruleset: PayrollRuleset) => !BEFORE_PUBLISHED_FLOORS.includes(payrollEngineOf(ruleset));

/**
 * What is wrong with an employer profile under a month's rules; empty when it
 * may be used. A group without a floor is not a problem of the profile: only a
 * person of that group is left out.
 */
export function employerProfileProblems(profile: PayrollEmployerProfile, ruleset: PayrollRuleset): EmployerProfileProblem[] {
    const found: EmployerProfileProblem[] = [];
    const floors = Object.entries(profile.occupationFloorsMinor);
    const ofActivity = accidentRateOf(profile.economicActivityCode, ruleset);
    if (profile.economicActivityCode.trim() === '') found.push('ACTIVITY_CODE_MISSING');
    else if (ofActivity === 'NO_SUCH_ACTIVITY') found.push('ACTIVITY_CODE_NOT_KID_2025');
    if (!wholeAtLeast(profile.workAccidentBp, ruleset.workAccidentMinBp) || profile.workAccidentBp > ruleset.workAccidentMaxBp) {
        found.push('WORK_ACCIDENT_RATE_OUT_OF_RANGE');
    } else if (typeof ofActivity === 'number' && ofActivity !== profile.workAccidentBp) {
        found.push('WORK_ACCIDENT_RATE_NOT_OF_ACTIVITY');
    }
    if (floors.length === 0) found.push('FLOORS_MISSING');
    if (floors.some(([group]) => !/^[1-9]$/.test(group))) found.push('FLOOR_GROUP_UNKNOWN');
    if (floors.some(([, minor]) => !wholeAtLeast(minor, ruleset.minimumWageMinor))) found.push('FLOOR_BELOW_MINIMUM_WAGE');
    if (holdsPublishedFloors(ruleset) && belowPublished(profile, ruleset, ruleset.validFrom)) found.push('FLOOR_BELOW_PUBLISHED');
    if (floors.some(([, minor]) => minor > ruleset.maximumBaseMinor)) found.push('FLOOR_ABOVE_MAXIMUM_BASE');
    if (!wholeAtLeast(profile.overtimeBp, ruleset.minimumOvertimeBp)) found.push('OVERTIME_BELOW_MINIMUM');
    if (!wholeAtLeast(profile.holidayBp, ruleset.minimumHolidayBp)) found.push('HOLIDAY_BELOW_MINIMUM');
    if (!wholeAtLeast(profile.nightPerHourMilli, ruleset.minimumNightPerHourMilli)) found.push('NIGHT_BELOW_MINIMUM');
    return found;
}

/** Whether a group's floor is under the published minimum of the activity. A floor under the minimum wage is named as that alone. */
function belowPublished(profile: PayrollEmployerProfile, ruleset: PayrollRuleset, periodCode: string): boolean {
    const published = publishedFloorsFor(profile.economicActivityCode, periodCode)?.byGroup ?? {};
    return Object.entries(profile.occupationFloorsMinor).some(
        ([group, minor]) => minor >= ruleset.minimumWageMinor && Object.hasOwn(published, group) && minor < published[group].leastMinor,
    );
}

/** What is wrong with a profile somebody proposes from a month on. The published minimum is asked for every month it is held for. */
export function proposedProfileProblems(profile: PayrollEmployerProfile, ruleset: PayrollRuleset, effectiveFrom: string): EmployerProfileProblem[] {
    const found = employerProfileProblems(profile, ruleset);
    if (!found.includes('FLOOR_BELOW_PUBLISHED') && belowPublished(profile, ruleset, effectiveFrom)) found.push('FLOOR_BELOW_PUBLISHED');
    return found;
}
