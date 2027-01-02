/**
 * The duties of a Bulgarian company that have a date (Inflect Business P30.3),
 * each with its authority, its rule, its condition and the text it was read
 * in. Pure and client-safe.
 *
 * It states dates and nothing more. It files nothing, and a duty is done only
 * when somebody recorded what the authority gave them for it.
 *
 * The texts were read on `DUTY_SOURCES_READ_ON` and no accountant has checked
 * them. A date is marked UNCONFIRMED when its text was not read whole in a law
 * or on the authority's own page, when nobody read whether it moves off a day
 * off, and for every year after the one the texts were read for.
 *
 * Changing a rule here changes what people rely on: change its source with it.
 *
 * @module lib/erp/duties/catalogue
 */
import { addCalendarDays, type CalendarDay } from '@/lib/working-days';
import { fixedDay, movedDay, workingDaysAfter, type DutyDay } from './dates';

export const DUTY_SOURCES_READ_ON = '2026-12-30';
/** The last year the texts were read for. */
export const DUTY_RULES_YEAR = 2027;
export const DUTY_FIRST_YEAR = 2026;
export const DUTY_LAST_YEAR = 2030;
export const DUTY_RULES_REVIEW = 'NOT_REVIEWED';

export const DUTY_AUTHORITIES = ['NAP', 'NOI', 'NSI', 'EMPLOYMENT_REGISTER', 'LABOUR_INSPECTORATE', 'COMMERCIAL_REGISTER'] as const;
export type DutyAuthority = (typeof DUTY_AUTHORITIES)[number];

/** What is done: something is filed, paid, or only has to be finished by the day. */
export type DutyAct = 'FILE' | 'PAY' | 'DO';

/**
 * When a duty is owed. OWED_BY_ALL has no condition; VAT_REGISTERED and
 * EMPLOYER are read from ERP's own records; SCOPE is the decision people took
 * about a filing; ASK is known to the company alone, so a person says.
 */
export type DutyCondition = 'OWED_BY_ALL' | 'VAT_REGISTERED' | 'EMPLOYER' | 'SCOPE' | 'ASK';

/** How the text was read. */
export type DutySourceGrade =
    /** The deciding words, in the law or on the authority's own page. */
    | 'READ'
    /** An older text, or part of it. */
    | 'READ_IN_PART';

export interface DutySource {
    readonly text: string;
    readonly url: string;
    readonly grade: DutySourceGrade;
}

type Every = 'MONTH' | 'QUARTER' | 'YEAR' | 'INSTALMENT' | 'EVENT';

export interface DutyDefinition {
    readonly code: string;
    readonly authority: DutyAuthority;
    readonly act: DutyAct;
    readonly every: Every;
    readonly condition: DutyCondition;
    /** The day the law names for a period, or null when the period asks for nothing. */
    readonly nominal: (period: string) => CalendarDay | null;
    /** TAX: a day off moves it. UNREAD: nobody read whether it does. */
    readonly moves: 'TAX' | 'UNREAD';
    readonly source: DutySource;
}

const DV = (id: number) => `https://dv.parliament.bg/DVWeb/showMaterialDV.jsp?idMat=${id}`;
const read = (text: string, url: string): DutySource => ({ text, url, grade: 'READ' });
const inPart = (text: string, url: string): DutySource => ({ text, url, grade: 'READ_IN_PART' });

const KSO = 'https://www.noi.bg/wp-content/uploads/KCO-7.pdf';
const KT = 'https://www.noi.bg/wp-content/uploads/KT-2.pdf';
const N13 = 'https://www.noi.bg/wp-content/uploads/naredba_N_13.pdf';
const NPOPDOO = 'https://www.mlsp.government.bg/uploads/7/tpoout/2026/npopdoo-01-2026.pdf';
const ZTRRYULNC = 'https://www.registryagency.bg/media/filer_public/2026/08/01/zakont_za_trgovskiia_registr_i_registra_na_iuridicheskite_litsa_s_nestopanska_tsel.pdf';
const ZMIP = 'https://www.registryagency.bg/media/filer_public/2026/01/08/zmip.pdf';

const two = (n: number) => String(n).padStart(2, '0');
/** `YYYY-MM` after a month. */
export function monthAfter(month: string): string {
    const [y, m] = month.split('-').map(Number);
    return m === 12 ? `${y + 1}-01` : `${y}-${two(m + 1)}`;
}
const lastDayOf = (month: string): CalendarDay => addCalendarDays(`${monthAfter(month)}-01`, -1);
const nextMonthOn = (day: number) => (month: string) => `${monthAfter(month)}-${two(day)}`;
const endOfNextMonth = (month: string) => lastDayOf(monthAfter(month));
/** The last day of the month after a quarter (`2027-Q1`: 30 April). */
const afterQuarter = (quarter: string) => endOfNextMonth(`${quarter.slice(0, 4)}-${two(Number(quarter.slice(6)) * 3)}`);
const nextYearOn = (day: string) => (year: string) => `${Number(year) + 1}-${day}`;

export const DUTIES = [
    // ─── НАП, every month ───────────────────────────────────────────────────
    { code: 'VAT_RETURN', authority: 'NAP', act: 'FILE', every: 'MONTH', condition: 'VAT_REGISTERED', nominal: nextMonthOn(14), moves: 'TAX', source: read('ЗДДС чл. 125 ал. 5', DV(2310)) },
    { code: 'VAT_PAYMENT', authority: 'NAP', act: 'PAY', every: 'MONTH', condition: 'VAT_REGISTERED', nominal: nextMonthOn(14), moves: 'TAX', source: read('ЗДДС чл. 89 ал. 1', DV(2310)) },
    { code: 'VIES_RETURN', authority: 'NAP', act: 'FILE', every: 'MONTH', condition: 'ASK', nominal: nextMonthOn(14), moves: 'TAX', source: read('ЗДДС чл. 125 ал. 2 и 5', DV(27387)) },
    { code: 'CONTRIBUTION_DECLARATIONS', authority: 'NAP', act: 'FILE', every: 'MONTH', condition: 'EMPLOYER', nominal: nextMonthOn(25), moves: 'UNREAD', source: read('Наредба Н-13 чл. 4 ал. 1 т. 1', N13) },
    { code: 'CONTRIBUTION_PAYMENT', authority: 'NAP', act: 'PAY', every: 'MONTH', condition: 'EMPLOYER', nominal: nextMonthOn(25), moves: 'UNREAD', source: read('КСО чл. 7 ал. 1', KSO) },
    { code: 'WAGE_TAX_DECLARATION', authority: 'NAP', act: 'FILE', every: 'MONTH', condition: 'EMPLOYER', nominal: nextMonthOn(25), moves: 'UNREAD', source: read('Наредба Н-13 чл. 4 ал. 3 т. 5', N13) },
    { code: 'WAGE_TAX', authority: 'NAP', act: 'PAY', every: 'MONTH', condition: 'EMPLOYER', nominal: nextMonthOn(25), moves: 'UNREAD', source: read('ЗДДФЛ чл. 65 ал. 11', DV(70591)) },
    { code: 'VOUCHER_TAX', authority: 'NAP', act: 'PAY', every: 'MONTH', condition: 'ASK', nominal: (m: string) => (m >= '2027-01' ? endOfNextMonth(m) : null), moves: 'TAX', source: read('ЗДДФЛ чл. 65 ал. 18', DV(248012)) },
    { code: 'SAFT_MONTH', authority: 'NAP', act: 'FILE', every: 'MONTH', condition: 'SCOPE', nominal: endOfNextMonth, moves: 'TAX', source: read('ДОПК чл. 71з и 71к', DV(233694)) },
    // ─── НАП, every quarter and instalment ──────────────────────────────────
    { code: 'PERSONAL_TAX_DECLARATION', authority: 'NAP', act: 'FILE', every: 'QUARTER', condition: 'ASK', nominal: afterQuarter, moves: 'TAX', source: read('ЗДДФЛ чл. 55 и 56', DV(70591)) },
    { code: 'FOREIGN_TAX_DECLARATION', authority: 'NAP', act: 'FILE', every: 'QUARTER', condition: 'ASK', nominal: afterQuarter, moves: 'TAX', source: read('ЗКПО чл. 201 ал. 1', DV(70591)) },
    { code: 'DIVIDEND_TAX', authority: 'NAP', act: 'PAY', every: 'QUARTER', condition: 'ASK', nominal: afterQuarter, moves: 'TAX', source: read('ЗДДФЛ чл. 65 ал. 2', DV(70591)) },
    { code: 'FOREIGN_WITHHOLDING_TAX', authority: 'NAP', act: 'PAY', every: 'QUARTER', condition: 'ASK', nominal: afterQuarter, moves: 'TAX', source: read('ЗКПО чл. 200', DV(4581)) },
    { code: 'CIVIL_CONTRACT_TAX', authority: 'NAP', act: 'PAY', every: 'QUARTER', condition: 'ASK', nominal: (q: string) => (q.endsWith('Q4') ? null : afterQuarter(q)), moves: 'TAX', source: inPart('ЗДДФЛ чл. 43 и 65 ал. 12', DV(13123)) },
    { code: 'PROFIT_TAX_ADVANCE', authority: 'NAP', act: 'PAY', every: 'INSTALMENT', condition: 'ASK', nominal: (m: string) => `${m}-${m.endsWith('-12') ? '01' : '15'}`, moves: 'TAX', source: read('ЗКПО чл. 83 до 90', DV(154257)) },
    // ─── НАП, every year ────────────────────────────────────────────────────
    { code: 'WAGE_TAX_YEAR_END', authority: 'NAP', act: 'DO', every: 'YEAR', condition: 'EMPLOYER', nominal: nextYearOn('01-31'), moves: 'TAX', source: read('ЗДДФЛ чл. 49 ал. 1', DV(2858)) },
    { code: 'WAGE_TAX_YEAR_END_PAYMENT', authority: 'NAP', act: 'PAY', every: 'YEAR', condition: 'ASK', nominal: nextYearOn('02-25'), moves: 'UNREAD', source: read('ЗДДФЛ чл. 49 и 65 ал. 11', DV(70591)) },
    { code: 'INCOME_STATEMENTS', authority: 'NAP', act: 'FILE', every: 'YEAR', condition: 'ASK', nominal: (y: string) => lastDayOf(`${Number(y) + 1}-02`), moves: 'TAX', source: read('ЗДДФЛ чл. 73 ал. 4', DV(132294)) },
    { code: 'PROFIT_TAX_ADVANCE_DECLARATION', authority: 'NAP', act: 'FILE', every: 'YEAR', condition: 'ASK', nominal: (y: string) => `${Number(y) + 1}-04-15`, moves: 'TAX', source: read('ЗКПО чл. 83 до 90', DV(154257)) },
    { code: 'PROFIT_TAX_RETURN', authority: 'NAP', act: 'FILE', every: 'YEAR', condition: 'SCOPE', nominal: nextYearOn('06-30'), moves: 'TAX', source: read('ЗКПО чл. 92 ал. 2', DV(154257)) },
    { code: 'PROFIT_TAX_PAYMENT', authority: 'NAP', act: 'PAY', every: 'YEAR', condition: 'ASK', nominal: nextYearOn('06-30'), moves: 'TAX', source: read('ЗКПО чл. 93', DV(248034)) },
    { code: 'SAFT_YEAR', authority: 'NAP', act: 'FILE', every: 'YEAR', condition: 'SCOPE', nominal: nextYearOn('06-30'), moves: 'TAX', source: read('ДОПК чл. 71к', DV(236528)) },
    // ─── НОИ ────────────────────────────────────────────────────────────────
    { code: 'BENEFIT_CERTIFICATES', authority: 'NOI', act: 'FILE', every: 'MONTH', condition: 'ASK', nominal: nextMonthOn(10), moves: 'UNREAD', source: read('НПОПДОО чл. 12 и 13', NPOPDOO) },
    { code: 'WORK_ACCIDENT', authority: 'NOI', act: 'FILE', every: 'EVENT', condition: 'ASK', nominal: (d: string) => workingDaysAfter(d, 5), moves: 'TAX', source: read('КСО чл. 57 ал. 1', KSO) },
    // ─── НСИ ────────────────────────────────────────────────────────────────
    { code: 'ACTIVITY_REPORT', authority: 'NSI', act: 'FILE', every: 'YEAR', condition: 'OWED_BY_ALL', nominal: nextYearOn('06-30'), moves: 'UNREAD', source: read('ПМС 355/2026, чл. 7 ал. 5', DV(248599)) },
    // ─── Employment Register: read from ERP's own employment events ─────────
    { code: 'EMPLOYMENT_HIRE', authority: 'EMPLOYMENT_REGISTER', act: 'FILE', every: 'EVENT', condition: 'EMPLOYER', nominal: () => null, moves: 'TAX', source: read('КТ чл. 62 ал. 3', KT) },
    { code: 'EMPLOYMENT_AMENDMENT', authority: 'EMPLOYMENT_REGISTER', act: 'FILE', every: 'EVENT', condition: 'EMPLOYER', nominal: () => null, moves: 'TAX', source: read('КТ чл. 62 ал. 3', KT) },
    { code: 'EMPLOYMENT_TERMINATION', authority: 'EMPLOYMENT_REGISTER', act: 'FILE', every: 'EVENT', condition: 'EMPLOYER', nominal: () => null, moves: 'TAX', source: read('КТ чл. 62 ал. 3', KT) },
    // ─── Labour Inspectorate ────────────────────────────────────────────────
    { code: 'OVERTIME_REPORT', authority: 'LABOUR_INSPECTORATE', act: 'FILE', every: 'YEAR', condition: 'ASK', nominal: nextYearOn('01-31'), moves: 'UNREAD', source: read('КТ чл. 149 ал. 2', KT) },
    // ─── Commercial Register ────────────────────────────────────────────────
    { code: 'ANNUAL_STATEMENTS', authority: 'COMMERCIAL_REGISTER', act: 'FILE', every: 'YEAR', condition: 'OWED_BY_ALL', nominal: nextYearOn('09-30'), moves: 'UNREAD', source: read('ЗСч чл. 38 ал. 1', DV(154257)) },
    { code: 'NO_ACTIVITY_DECLARATION', authority: 'COMMERCIAL_REGISTER', act: 'FILE', every: 'YEAR', condition: 'ASK', nominal: nextYearOn('06-30'), moves: 'UNREAD', source: inPart('ЗСч чл. 38 ал. 9 т. 2', DV(154257)) },
    { code: 'REGISTER_CHANGE', authority: 'COMMERCIAL_REGISTER', act: 'FILE', every: 'EVENT', condition: 'ASK', nominal: (d: string) => addCalendarDays(d, 7), moves: 'UNREAD', source: read('ЗТРРЮЛНЦ чл. 6 ал. 2', ZTRRYULNC) },
    { code: 'BENEFICIAL_OWNER_CHANGE', authority: 'COMMERCIAL_REGISTER', act: 'FILE', every: 'EVENT', condition: 'ASK', nominal: (d: string) => addCalendarDays(d, 7), moves: 'UNREAD', source: read('ЗМИП чл. 63', ZMIP) },
] as const satisfies readonly DutyDefinition[];

export type DutyCode = (typeof DUTIES)[number]['code'];
const BY_CODE = new Map<string, DutyDefinition>(DUTIES.map((d) => [d.code, d]));

export function dutyOf(code: string): (DutyDefinition & { readonly code: DutyCode }) | null {
    return (BY_CODE.get(code) as (DutyDefinition & { readonly code: DutyCode }) | undefined) ?? null;
}

/** The duties a person starts by saying that something happened, and when. */
export const NOTED_EVENTS = ['WORK_ACCIDENT', 'REGISTER_CHANGE', 'BENEFICIAL_OWNER_CHANGE'] as const satisfies readonly DutyCode[];
export type NotedEvent = (typeof NOTED_EVENTS)[number];

/** Duties that say somebody was ill or hurt. Only somebody who may read medical papers learns anything of them. */
export const PRIVATE_DUTIES = ['BENEFIT_CERTIFICATES', 'WORK_ACCIDENT'] as const satisfies readonly DutyCode[];
export const isPrivateDuty = (code: string): boolean => (PRIVATE_DUTIES as readonly string[]).includes(code);

/** Why a date is not one to rely on without asking. */
export type DutyDoubt = 'SOURCE_IN_PART' | 'MOVE_UNREAD' | 'YEAR_UNREAD';

export interface DutyOccurrence extends DutyDay {
    readonly code: DutyCode;
    readonly period: string;
    readonly doubts: readonly DutyDoubt[];
}

/** Why a day is unconfirmed, nothing when it is not. */
export function doubtsOf(duty: DutyDefinition, day: DutyDay): DutyDoubt[] {
    return [
        ...(duty.source.grade === 'READ_IN_PART' ? ['SOURCE_IN_PART' as const] : []),
        ...(day.possiblyUntil !== null ? ['MOVE_UNREAD' as const] : []),
        ...(Number(day.nominalDay.slice(0, 4)) > DUTY_RULES_YEAR ? ['YEAR_UNREAD' as const] : []),
    ];
}

/** One duty for one period, or null when the period asks for nothing. */
export function dutyOccurrence(code: DutyCode, period: string): DutyOccurrence | null {
    const duty = dutyOf(code);
    const nominal = duty?.nominal(period) ?? null;
    if (!duty || nominal === null) return null;
    const day = duty.moves === 'TAX' ? movedDay(nominal) : fixedDay(nominal);
    return { code, period, ...day, doubts: doubtsOf(duty, day) };
}

function periodsFor(every: Every, year: number): string[] {
    const last = String(year - 1);
    switch (every) {
        case 'MONTH':
            return [`${last}-12`, ...Array.from({ length: 11 }, (_, i) => `${year}-${two(i + 1)}`)];
        case 'QUARTER':
            return [`${last}-Q4`, `${year}-Q1`, `${year}-Q2`, `${year}-Q3`];
        case 'INSTALMENT':
            return [4, 5, 6, 7, 8, 9, 10, 11, 12].map((m) => `${year}-${two(m)}`);
        case 'YEAR':
            return [last];
        default:
            return [];
    }
}

/**
 * Every duty of a year, each once, by its day: the ones the law names a day
 * for in it, and one moved into it from the last days of the year before.
 * Events are added from what happened.
 */
export function dutiesOfYear(year: number): DutyOccurrence[] {
    const within = (day: string) => day.startsWith(`${year}-`);
    const all = DUTIES.flatMap((d) => [...new Set([...periodsFor(d.every, year - 1), ...periodsFor(d.every, year)])].map((p) => dutyOccurrence(d.code, p)));
    return all.filter((o): o is DutyOccurrence => o !== null && (within(o.nominalDay) || within(o.dueDay))).sort(byDay);
}

/** The order of every list: by the last day to act, then as the catalogue has them. */
export function byDay(a: Pick<DutyOccurrence, 'dueDay' | 'code' | 'period'>, b: Pick<DutyOccurrence, 'dueDay' | 'code' | 'period'>): number {
    const place = (code: string) => DUTIES.findIndex((d) => d.code === code);
    return a.dueDay.localeCompare(b.dueDay) || place(a.code) - place(b.code) || a.period.localeCompare(b.period);
}

/** A record under a whole year answers for each of its periods: "no dividends in 2027" is said once. */
export function coveringYear(code: DutyCode, period: string): string | null {
    const every = dutyOf(code)?.every;
    return every === 'MONTH' || every === 'QUARTER' || every === 'INSTALMENT' ? period.slice(0, 4) : null;
}

/** Whether a period is one this duty has. */
export function isDutyPeriod(code: DutyCode, period: string): boolean {
    const every = dutyOf(code)?.every;
    const shape = every === 'MONTH' ? /^\d{4}-(0[1-9]|1[0-2])$/ : every === 'INSTALMENT' ? /^\d{4}-(0[4-9]|1[0-2])$/ : every === 'QUARTER' ? /^\d{4}-Q[1-4]$/
        : every === 'YEAR' ? /^\d{4}$/ : /^\d{4}-\d{2}-\d{2}$/;
    return shape.test(period) && dutyOccurrence(code, period) !== null;
}
