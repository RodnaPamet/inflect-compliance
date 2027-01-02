/**
 * The book of overtime and the year's report (Inflect Business P32.3). Pure.
 *
 * The book holds what НРВПО чл. 18, ал. 1 asks: the names, the number of the
 * order, the day and hour the overtime began and ended, what was paid for it,
 * and the day of rest given. The report adds the book up for the Labour
 * Inspectorate (КТ чл. 149, ал. 2). No form for it was found in the law or the
 * ordinance, so this is a list of totals a person copies into whatever the
 * inspectorate takes, and nothing here is sent.
 *
 * @module lib/erp/hr/overtime-book
 */
import { wallClockIn } from '@/lib/tasks/deadline';
import type { PayslipFigures } from '@/lib/erp/payroll/types';
import type { OvertimeMinutes } from './attendance';
import { isOutsideLimits, OVERTIME_CASES, type OvertimeCase } from './labour-limits';
import type { OvertimeBookRow, OvertimeBookView, OvertimeYearReport } from './labour-wire';

// ─── What was paid ────────────────────────────────────────────────────────

/** `total` shared by weight, to the cent: what rounding leaves goes to the largest remainders, the first ones on a tie. */
export function sharedByMinutes(total: number, minutes: readonly number[]): number[] {
    const all = minutes.reduce((n, m) => n + m, 0);
    if (all === 0) return minutes.map(() => 0);
    const parts = minutes.map((m, at) => ({ at, whole: Math.floor((total * m) / all), rest: (total * m) % all }));
    const left = total - parts.reduce((n, p) => n + p.whole, 0);
    const first = new Set([...parts].sort((a, b) => b.rest - a.rest || a.at - b.at).slice(0, left).map((p) => p.at));
    return parts.map((p) => p.whole + (first.has(p.at) ? 1 : 0));
}

const LINE_OF = { workingDay: 'overtime', restDay: 'overtime-rest-day', holiday: 'overtime-holiday' } as const;
const KINDS = ['workingDay', 'restDay', 'holiday'] as const;

/**
 * What one month's payslip paid for each of its overtime shifts. A payslip
 * pays the month's overtime in a line for each kind of day, and before 2027 in
 * one line; each is shared among the shifts by their minutes. Null for every
 * shift when the payslip and the shifts do not speak of the same overtime, to
 * the minute: a month approved again changes the shifts before its pay.
 */
export function overtimePaid(figures: Pick<PayslipFigures, 'engine' | 'lines'>, shifts: readonly OvertimeMinutes[]): (number | null)[] {
    const byDay = figures.engine === 'payroll-engine/3';
    const paid = shifts.map(() => 0);
    for (const kind of KINDS) {
        const minutes = shifts.map((s) => (byDay ? s[kind] : kind === 'workingDay' ? s.workingDay + s.restDay + s.holiday : 0));
        const line = figures.lines.find((l) => l.key === LINE_OF[kind]);
        if ((line?.operands.minutes ?? 0) !== minutes.reduce((n, m) => n + m, 0)) return shifts.map(() => null);
        if (line) sharedByMinutes(line.amountMinor, minutes).forEach((amount, i) => { paid[i] += amount; });
    }
    return paid;
}

export function dayKindOf(m: OvertimeMinutes): OvertimeBookRow['dayKind'] {
    const kinds = KINDS.filter((k) => m[k] > 0);
    if (kinds.length !== 1) return 'MIXED';
    return kinds[0] === 'holiday' ? 'HOLIDAY' : kinds[0] === 'restDay' ? 'REST_DAY' : 'WORKING_DAY';
}

// ─── The year's totals ────────────────────────────────────────────────────

export interface BookEntry extends OvertimeMinutes {
    readonly row: OvertimeBookRow;
    readonly employmentId: string;
    readonly employeeId: string;
}

export function overtimeYearReport(
    year: number, entries: readonly BookEntry[],
    terms: { readonly yearHours: number; readonly agreementReference: string | null; readonly openMonths: readonly string[] },
): OvertimeYearReport {
    const sum = (of: readonly BookEntry[], value: (e: BookEntry) => number) => of.reduce((n, e) => n + value(e), 0);
    const people = (of: readonly BookEntry[]) => new Set(of.map((e) => e.employeeId)).size;
    const limited = Map.groupBy(entries.filter((e) => !isOutsideLimits(e.row.overtimeCase)), (e) => e.employeeId);
    return {
        year, dueOn: `${year + 1}-01-31`, people: people(entries), minutes: sum(entries, (e) => e.row.minutes),
        workingDayMinutes: sum(entries, (e) => e.workingDay), restDayMinutes: sum(entries, (e) => e.restDay), holidayMinutes: sum(entries, (e) => e.holiday),
        nightMinutes: sum(entries, (e) => e.night),
        byCase: [...OVERTIME_CASES, null].flatMap((overtimeCase) => {
            const of = entries.filter((e) => e.row.overtimeCase === overtimeCase);
            return of.length === 0 ? [] : [{ overtimeCase, people: people(of), minutes: sum(of, (e) => e.row.minutes) }];
        }),
        overYearLimit: [...limited.values()].filter((of) => sum(of, (e) => e.row.minutes) > terms.yearHours * 60).length,
        yearHours: terms.yearHours, agreementReference: terms.agreementReference, openMonths: terms.openMonths,
        withoutOrder: entries.filter((e) => e.row.orderNumber === null).length,
        withoutAmount: entries.filter((e) => e.row.amountMinor === null).length,
    };
}

// ─── On paper ─────────────────────────────────────────────────────────────

export type BookLocale = 'bg' | 'en';
type Words = readonly [bg: string, en: string];
const say = (w: Words, locale: BookLocale) => w[locale === 'bg' ? 0 : 1];

const money = (minor: number) => `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, '0')}`;
/** `7:30`: hours and minutes, never a rounded figure. */
export const clockHours = (minutes: number): string => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
const dayOn = (day: string, locale: BookLocale) => (locale === 'bg' ? `${day.slice(8, 10)}.${day.slice(5, 7)}.${day.slice(0, 4)} г.` : day);
const moment = (iso: string, timeZone: string, locale: BookLocale) => {
    const local = wallClockIn(new Date(iso), timeZone).toISOString();
    return `${dayOn(local.slice(0, 10), locale)} ${local.slice(11, 16)}`;
};

/** The cases of КТ чл. 144, in the words of the article, shortened. */
const CASE_WORDS: Readonly<Record<OvertimeCase, Words>> = {
    1: ['т. 1, отбрана на страната', 'item 1, national defence'],
    2: ['т. 2, работа на служители на МВР', 'item 2, work of staff of the Ministry of the Interior'],
    3: ['т. 3, последици от бедствия', 'item 3, effects of disasters'],
    4: ['т. 4, неотложни обществено необходими работи', 'item 4, urgent work the public needs'],
    5: ['т. 5, аварийно-възстановителни работи и поправки', 'item 5, emergency restoration and repairs'],
    6: ['т. 6, довършване на започната работа', 'item 6, finishing work that was begun'],
    7: ['т. 7, усилена сезонна работа', 'item 7, intensive seasonal work'],
};
const DAY_WORDS: Readonly<Record<OvertimeBookRow['dayKind'], Words>> = {
    WORKING_DAY: ['работен ден', 'working day'], REST_DAY: ['почивен ден', 'rest day'], HOLIDAY: ['празник', 'public holiday'], MIXED: ['повече от един вид ден', 'more than one kind of day'],
};
export const caseWords = (overtimeCase: OvertimeCase | null, locale: BookLocale): string =>
    overtimeCase === null ? say(['не е посочен', 'not stated'], locale) : say(CASE_WORDS[overtimeCase], locale);

const BOOK_COLUMNS: ReadonlyArray<{ readonly key: string; readonly label: Words; readonly weight: number; readonly value: (r: OvertimeBookRow, locale: BookLocale) => string }> = [
    { key: 'name', label: ['Име, презиме и фамилия', 'Full name'], weight: 19, value: (r) => r.statutoryName ?? '' },
    { key: 'order', label: ['Заповед №', 'Order no.'], weight: 11, value: (r, l) => (r.orderNumber === null ? '' : `${r.orderNumber}${r.orderedOn === null ? '' : ` / ${dayOn(r.orderedOn, l)}`}`) },
    { key: 'case', label: ['Случай по чл. 144', 'Case of art. 144'], weight: 14, value: (r, l) => caseWords(r.overtimeCase, l) },
    { key: 'from', label: ['Начало', 'Began'], weight: 11, value: (r, l) => moment(r.startsAt, r.timeZone, l) },
    { key: 'to', label: ['Край', 'Ended'], weight: 11, value: (r, l) => moment(r.endsAt, r.timeZone, l) },
    { key: 'hours', label: ['Часове', 'Hours'], weight: 7, value: (r) => clockHours(r.minutes) },
    { key: 'day', label: ['Вид ден', 'Kind of day'], weight: 9, value: (r, l) => say(DAY_WORDS[r.dayKind], l) },
    { key: 'paid', label: ['Платено, евро', 'Paid, euro'], weight: 8, value: (r) => (r.amountMinor === null ? '' : money(r.amountMinor)) },
    { key: 'rest', label: ['Ден за почивка', 'Day of rest'], weight: 10, value: (r, l) => (r.restDayOn === null ? '' : dayOn(r.restDayOn, l)) },
];

export interface BookColumn {
    readonly key: string;
    readonly header: string;
    readonly weight: number;
}
export const bookColumns = (locale: BookLocale): BookColumn[] => BOOK_COLUMNS.map((c) => ({ key: c.key, header: say(c.label, locale), weight: c.weight }));
export const bookCells = (r: OvertimeBookRow, locale: BookLocale): Record<string, string> => Object.fromEntries(BOOK_COLUMNS.map((c) => [c.key, c.value(r, locale)]));

/** The book as rows of a table, its headings first. */
export function bookSheet(view: OvertimeBookView, locale: BookLocale): string[][] {
    return [BOOK_COLUMNS.map((c) => say(c.label, locale)), ...view.rows.map((r) => BOOK_COLUMNS.map((c) => c.value(r, locale)))];
}

/** The report as lines of a label and a figure. */
export function reportLines(view: OvertimeBookView, locale: BookLocale): (readonly [label: string, value: string])[] {
    const r = view.report;
    const line = (label: Words, value: string): readonly [string, string] => [say(label, locale), value];
    return [
        line(['Работодател', 'Employer'], view.employerName),
        line(['Година', 'Year'], String(r.year)),
        line(['Хора с извънреден труд', 'People who worked overtime'], String(r.people)),
        line(['Извънреден труд, часове', 'Overtime, hours'], clockHours(r.minutes)),
        line(['  в работни дни', '  on working days'], clockHours(r.workingDayMinutes)),
        line(['  в почивни дни', '  on rest days'], clockHours(r.restDayMinutes)),
        line(['  на празници', '  on public holidays'], clockHours(r.holidayMinutes)),
        line(['  от тях през нощта', '  of them at night'], clockHours(r.nightMinutes)),
        ...r.byCase.map((c): readonly [string, string] => [
            `${say(['Случай по чл. 144', 'Case of art. 144'], locale)}: ${caseWords(c.overtimeCase, locale)}`,
            `${clockHours(c.minutes)} (${say(['хора', 'people'], locale)}: ${c.people})`,
        ]),
        line(['Годишна граница за един човек, часове', 'Yearly limit for one person, hours'], `${r.yearHours}${r.agreementReference === null ? '' : ` (${r.agreementReference})`}`),
        line(['Хора над годишната граница', 'People over the yearly limit'], String(r.overYearLimit)),
        line(['Записи без заповед', 'Entries without an order'], String(r.withoutOrder)),
        line(['Записи без платена сума', 'Entries without an amount paid'], String(r.withoutAmount)),
        line(['Месеци с неодобрено време, които не са включени', 'Months whose time is not approved and is left out'], r.openMonths.length === 0 ? say(['няма', 'none'], locale) : r.openMonths.join(', ')),
        line(['Подава се в инспекцията по труда до', 'Due at the Labour Inspectorate by'], dayOn(r.dueOn, locale)),
    ];
}

export const BOOK_TITLES: Readonly<Record<'BOOK' | 'REPORT', Words>> = {
    BOOK: ['Книга за извънредния труд', 'Book of overtime'],
    REPORT: ['Отчет за извънредния труд', 'Report on overtime'],
};
const LAW: Readonly<Record<'BOOK' | 'REPORT', Words>> = {
    BOOK: ['Кодекс на труда, чл. 149, ал. 1. Наредба за работното време, почивките и отпуските, чл. 18.', 'Labour Code art. 149(1). Ordinance on working time, breaks and leave, art. 18.'],
    REPORT: ['Кодекс на труда, чл. 149, ал. 2. Обобщение за ръчно подаване, не е образец на инспекцията.', 'Labour Code art. 149(2). A summary to be filed by hand, not a form of the inspectorate.'],
};
export const bookTitle = (what: 'BOOK' | 'REPORT', locale: BookLocale): string => say(BOOK_TITLES[what], locale);
export const bookLaw = (what: 'BOOK' | 'REPORT', locale: BookLocale): string => say(LAW[what], locale);
export const signatureWords = (locale: BookLocale): string => say(['Подпис и печат на работодателя', 'Signature and seal of the employer'], locale);
export const emptyWords = (locale: BookLocale): string => say(['Няма извънреден труд в одобрените месеци на годината.', 'No overtime in the approved months of the year.'], locale);
export const pageWords = (page: number, total: number, locale: BookLocale): string => `${say(['Страница', 'Page'], locale)} ${page} / ${total}`;
