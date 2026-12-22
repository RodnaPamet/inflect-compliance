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
import { isServiceMonth } from './deadlines';
import type { FundRate, LabourCategory, PayrollEmployerProfile, PayrollRuleset, PensionCohort, RuleSource } from './types';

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

/** Every rule set, oldest first. Their months never overlap. */
export const PAYROLL_RULESETS: readonly PayrollRuleset[] = [
    { code: 'BG-2026-01', validFrom: '2026-01', validTo: '2026-07', maximumBaseMinor: 211_164, selfInsuredMinimumMinor: 55_066, ...RULES_2026 },
    { code: 'BG-2026-08', validFrom: '2026-08', validTo: '2026-12', maximumBaseMinor: 230_000, selfInsuredMinimumMinor: 62_020, ...RULES_2026 },
];

/** Whether a rule set covers a service month. */
export function rulesetCovers(ruleset: Pick<PayrollRuleset, 'validFrom' | 'validTo'>, periodCode: string): boolean {
    return isServiceMonth(periodCode) && ruleset.validFrom <= periodCode && periodCode <= ruleset.validTo;
}

/** The rules of a service month (`YYYY-MM`), or null when none cover it. */
export function rulesetForPeriod(periodCode: string): PayrollRuleset | null {
    return PAYROLL_RULESETS.find((r) => rulesetCovers(r, periodCode)) ?? null;
}

/** A shipped rule set by its code. */
export function rulesetByCode(code: string): PayrollRuleset | null {
    return PAYROLL_RULESETS.find((r) => r.code === code) ?? null;
}

export const EMPLOYER_PROFILE_PROBLEMS = [
    'ACTIVITY_CODE_MISSING',
    'WORK_ACCIDENT_RATE_OUT_OF_RANGE',
    'FLOORS_MISSING',
    'FLOOR_GROUP_UNKNOWN',
    'FLOOR_BELOW_MINIMUM_WAGE',
    'FLOOR_ABOVE_MAXIMUM_BASE',
    'OVERTIME_BELOW_MINIMUM',
    'HOLIDAY_BELOW_MINIMUM',
    'NIGHT_BELOW_MINIMUM',
] as const;
export type EmployerProfileProblem = (typeof EMPLOYER_PROFILE_PROBLEMS)[number];

const wholeAtLeast = (value: number, least: number) => Number.isSafeInteger(value) && value >= least;

/**
 * What is wrong with an employer profile under a month's rules; empty when it
 * may be used. A group without a floor is not a problem of the profile: only a
 * person of that group is left out.
 */
export function employerProfileProblems(profile: PayrollEmployerProfile, ruleset: PayrollRuleset): EmployerProfileProblem[] {
    const found: EmployerProfileProblem[] = [];
    const floors = Object.entries(profile.occupationFloorsMinor);
    if (profile.economicActivityCode.trim() === '') found.push('ACTIVITY_CODE_MISSING');
    if (!wholeAtLeast(profile.workAccidentBp, ruleset.workAccidentMinBp) || profile.workAccidentBp > ruleset.workAccidentMaxBp) {
        found.push('WORK_ACCIDENT_RATE_OUT_OF_RANGE');
    }
    if (floors.length === 0) found.push('FLOORS_MISSING');
    if (floors.some(([group]) => !/^[1-9]$/.test(group))) found.push('FLOOR_GROUP_UNKNOWN');
    if (floors.some(([, minor]) => !wholeAtLeast(minor, ruleset.minimumWageMinor))) found.push('FLOOR_BELOW_MINIMUM_WAGE');
    if (floors.some(([, minor]) => minor > ruleset.maximumBaseMinor)) found.push('FLOOR_ABOVE_MAXIMUM_BASE');
    if (!wholeAtLeast(profile.overtimeBp, ruleset.minimumOvertimeBp)) found.push('OVERTIME_BELOW_MINIMUM');
    if (!wholeAtLeast(profile.holidayBp, ruleset.minimumHolidayBp)) found.push('HOLIDAY_BELOW_MINIMUM');
    if (!wholeAtLeast(profile.nightPerHourMilli, ruleset.minimumNightPerHourMilli)) found.push('NIGHT_BELOW_MINIMUM');
    return found;
}
