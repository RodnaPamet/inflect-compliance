/**
 * The control sheets of a declaration (Inflect Business P24.1): what a person
 * enters in НАП's own program or form, field by field. Neither is a file НАП
 * reads: the layouts were not found in a form that could be checked, so none
 * is written.
 *
 * Client-safe and pure; the caller turns the rows into CSV.
 *
 * @module lib/erp/declarations/sheet
 */
import type { ColumnCode, D1Record, D6Column, RecordCode } from './contract';

export type SheetLocale = 'bg' | 'en';
type Words = readonly [bg: string, en: string];

/** Cents as the form writes them: a point and two decimals. */
const money = (minor: number) => `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, '0')}`;
const percent = (bp: number) => money(bp);
const CODE_ON_FORM: Readonly<Record<RecordCode | ColumnCode, Words>> = {
    INITIAL: ['редовни данни', 'regular'], REGULAR: ['редовни данни', 'regular'], CORRECTION: ['коригиращи данни', 'correcting'], DELETION: ['заличаване', 'deletion'],
};

/** The fields of declaration 1 in the form's order. */
const RECORD_FIELDS: ReadonlyArray<readonly [item: string, label: Words, value: (r: D1Record) => string | number | null]> = [
    ['2', ['Месец', 'Month'], (r) => r.periodLabel.slice(5, 7)],
    ['3', ['Година', 'Year'], (r) => r.periodLabel.slice(0, 4)],
    ['4', ['Код на задълженото лице', 'Employer code'], (r) => r.employerId],
    ['5', ['ЕГН, ЛНЧ или служебен номер', 'Personal number'], (r) => r.personId],
    ['5.1', ['Вид на номера', 'Kind of number'], (r) => r.personIdKind],
    ['6', ['Фамилия', 'Family name'], (r) => r.familyName],
    ['7', ['Инициали', 'Initials'], (r) => r.initials],
    ['12', ['Вид осигурен', 'Insured type'], (r) => r.insuredType],
    ['12.1', ['Квалификационна група', 'Occupation group'], (r) => r.occupationGroup],
    ['12.2', ['Код на икономическа дейност', 'Activity code'], (r) => r.activityCode],
    ['12.3', ['№ на основната икономическа дейност', 'Main activity row'], (r) => r.activityRow],
    ['14', ['Начален ден на осигуряването', 'First insured day'], (r) => r.startDay],
    ['15', ['Последен ден в осигуряване', 'Last insured day'], (r) => r.endDay],
    ['16', ['Дни в осигуряване', 'Insured days'], (r) => r.insuredDays],
    ['16', ['Законови часове дневно', 'Legal daily hours'], (r) => r.legalDailyHours],
    ['16', ['Договорени часове дневно', 'Agreed daily hours'], (r) => r.agreedDailyHours],
    ['16.1', ['Отработени и други дни с вноски', 'Days worked and other days with contributions'], (r) => r.paidDays],
    ['16.2', ['Дни във временна неработоспособност, платени от НОИ', 'Sick days paid by the fund'], (r) => r.fundSickDays],
    ['16.5', ['Дни неплатен отпуск, зачетени за стаж', 'Unpaid leave days counted as service'], (r) => r.unpaidLeaveDays],
    ['16.А', ['Дни с възнаграждение от работодателя при болест', 'Sick days paid by the employer'], (r) => r.employerSickDays],
    ['16.7', ['Отработени часове', 'Hours'], (r) => r.hours],
    ['16.8', ['Извънреден труд, часове', 'Overtime hours'], (r) => r.overtimeHours],
    ['17', ['Доход за здравни вноски при болест', 'Income for health contributions while sick'], (r) => money(r.sickHealthIncomeMinor)],
    ['18', ['Здравна вноска върху т. 17, %', 'Health rate on item 17, %'], (r) => percent(r.sickHealthRateBp)],
    ['21', ['Осигурителен доход', 'Insurable income'], (r) => money(r.insurableIncomeMinor)],
    ['22', ['Вноска за ДОО без ТЗПБ, %', 'State insurance rate without the accident fund, %'], (r) => percent(r.stateEmployerBp + r.stateEmployeeBp)],
    ['22.1', ['Здравна вноска, %', 'Health rate, %'], (r) => percent(r.healthEmployerBp + r.healthEmployeeBp)],
    ['22.2', ['Вноска за ТЗПБ, %', 'Accident fund rate, %'], (r) => percent(r.accidentBp)],
    ['26', ['Вноска за универсален пенсионен фонд, %', 'Universal pension fund rate, %'], (r) => percent(r.pensionFundEmployerBp + r.pensionFundEmployeeBp)],
    ['27', ['Доход само за здравни вноски', 'Income for health contributions alone'], (r) => money(r.healthOnlyIncomeMinor)],
    ['28', ['Здравна вноска върху т. 27, %', 'Health rate on item 27, %'], (r) => percent(r.healthOnlyRateBp)],
    ['29', ['Брутно трудово възнаграждение', 'Gross pay'], (r) => money(r.grossPayMinor)],
    ['31', ['Начислен месечен облагаем доход', 'Taxable income of the month'], (r) => money(r.taxableIncomeMinor)],
    ['31а', ['Начислен месечен данък', 'Income tax of the month'], (r) => money(r.incomeTaxMinor)],
    ['34', ['Нетно възнаграждение', 'Net pay'], (r) => money(r.netPayMinor)],
];

const pick = (words: Words, locale: SheetLocale) => words[locale === 'bg' ? 0 : 1];

export interface RecordField {
    readonly item: string;
    readonly label: string;
    readonly value: string;
}
/** One record as the form lists it. */
export function recordFields(r: D1Record, code: RecordCode, locale: SheetLocale): RecordField[] {
    return [
        { item: '1', label: pick(['Код корекция', 'Correction code'], locale), value: pick(CODE_ON_FORM[code], locale) },
        ...RECORD_FIELDS.map(([item, label, value]) => ({ item, label: pick(label, locale), value: String(value(r) ?? '') })),
    ];
}

/** Declaration 1: a person a row, a field a column. */
export function recordSheet(records: ReadonlyArray<{ readonly recordCode: RecordCode; readonly record: D1Record }>, locale: SheetLocale): string[][] {
    const heads = [['1', pick(['Код корекция', 'Correction code'], locale)], ...RECORD_FIELDS.map(([item, label]) => [item, pick(label, locale)])];
    return [heads.map(([item, label]) => `${item}. ${label}`), ...records.map((r) => recordFields(r.record, r.recordCode, locale).map((f) => f.value))];
}

/** Declaration 6: a column of the form a row. */
export function columnSheet(columns: readonly D6Column[], locale: SheetLocale): string[][] {
    const heads: Words[] = [
        ['7. Вид данни', '7. Data'], ['8. Код за вид плащане', '8. Payment code'], ['9. Месец и година', '9. Month and year'], ['10. ДОО', '10. State insurance'],
        ['12. Универсален пенсионен фонд', '12. Universal pension fund'], ['13. Професионален пенсионен фонд', '13. Professional pension fund'],
        ['14. Здравно осигуряване', '14. Health insurance'], ['16. Данък по чл. 42 ЗДДФЛ', '16. Tax under art. 42'], ['18. Дата на изплащане', '18. Date of payment'],
    ];
    return [
        heads.map((h) => pick(h, locale)),
        ...columns.map((c) => [
            pick(CODE_ON_FORM[c.columnCode], locale), c.paymentCode, `${c.columnMonth.slice(5)}.${c.columnMonth.slice(0, 4)}`, money(c.amounts.stateInsuranceMinor), money(c.amounts.universalPensionMinor),
            money(c.amounts.professionalPensionMinor), money(c.amounts.healthInsuranceMinor), money(c.amounts.incomeTaxMinor), c.columnDay.split('-').reverse().join('.'),
        ]),
    ];
}
