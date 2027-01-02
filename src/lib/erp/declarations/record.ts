/**
 * Declaration 1 from an approved payslip (Inflect Business P24.1). Pure.
 *
 * A record is built from the payslip's own lines, never from its fund totals,
 * because the health fund adds three incomes the form states apart. What the
 * law's rates give on the record is then worked out again, the way НАП does
 * it, so a payroll that is one cent away is found before anything is filed.
 *
 * @module lib/erp/declarations/record
 */
import { OVERTIME_PAY_CODES } from '@/lib/erp/hr/months';
import type { PayrollEmployerProfile, PayrollInput, PayslipFigures } from '@/lib/erp/payroll/types';
import { ZERO_D6, type D1Key, type D1Record, type D6Amounts, type DeclarationFindingCode, type DeclarationNameParts } from './contract';

/** Hours of a legal working day. */
const LEGAL_DAILY_HOURS = 8;

export interface RecordPerson {
    readonly statutoryName: string;
    readonly identifierKind: 'EGN' | 'LNCH' | 'NAP_SERVICE_NUMBER';
    readonly personalIdentifier: string;
    /** What a person recorded, when the name does not divide by itself. */
    readonly nameParts: DeclarationNameParts | null;
}

export interface RecordSource {
    readonly periodLabel: string;
    readonly employerId: string;
    readonly activityRow: string | null;
    readonly profile: Pick<PayrollEmployerProfile, 'economicActivityCode'>;
    readonly input: PayrollInput;
    readonly figures: PayslipFigures;
    readonly person: RecordPerson | null;
}

/** The form is filled in with Cyrillic letters only. */
export const CYRILLIC_FAMILY_NAME = /^\p{Script=Cyrillic}[\p{Script=Cyrillic} '’-]{0,59}$/u;
export const CYRILLIC_INITIALS = /^\p{Script=Cyrillic}{1,2}$/u;
const fitsForm = (n: DeclarationNameParts | null): DeclarationNameParts | null => (n && CYRILLIC_FAMILY_NAME.test(n.familyName) && CYRILLIC_INITIALS.test(n.initials) ? n : null);

/** Bulgarian names are the given, the father's and the family name. Any other number of parts, or other letters, needs a person to say. */
export function divideName(statutoryName: string): DeclarationNameParts | null {
    const parts = statutoryName.trim().split(/\s+/);
    if (parts.length !== 3 || parts.some((p) => !/^\p{L}[\p{L}'’-]*$/u.test(p))) return null;
    return fitsForm({ familyName: parts[2].toUpperCase(), initials: `${parts[0][0]}${parts[1][0]}`.toUpperCase() });
}

/** Four digits of the activity classification, however the profile writes them (`62.01`, `6201`). */
export function activityCodeOf(code: string): string | null {
    const digits = code.replace(/[.\s]/g, '');
    return /^\d{4}$/.test(digits) ? digits : null;
}

const hoursOf = (minutes: number) => Math.round(minutes / 60);

export type RecordOutcome = { readonly record: D1Record; readonly problems: readonly [] } | { readonly record: null; readonly problems: readonly DeclarationFindingCode[] };

export function buildRecord(s: RecordSource): RecordOutcome {
    const { input, figures, person } = s;
    const problems: DeclarationFindingCode[] = [];
    const name = person ? (person.nameParts ? fitsForm(person.nameParts) : divideName(person.statutoryName)) : null;
    const activityCode = activityCodeOf(s.profile.economicActivityCode);
    if (!person) problems.push('IDENTITY_MISSING');
    else if (!name) problems.push('NAME_NOT_DIVIDED');
    if (input.worker.kind !== 'STANDARD' || input.worker.category !== 'III') problems.push('WORKER_NOT_SUPPORTED');
    if (!activityCode) problems.push('ACTIVITY_CODE_NOT_FOUR_DIGITS');
    if (!s.activityRow) problems.push('ACTIVITY_ROW_MISSING');

    const line = (key: string) => figures.lines.find((l) => l.key === key);
    const amount = (key: string) => line(key)?.amountMinor ?? 0;
    const operand = (key: string, name: string) => Number(line(key)?.operands[name] ?? 0);
    const rate = (side: 'employer' | 'employee', ...funds: string[]) => funds.reduce((n, f) => n + operand(`${side}:${f}`, 'rateBp'), 0);
    const units = (code: string) => input.time[code] ?? { minutes: 0, days: 0 };
    // Every hour over the agreed time, whatever day it fell on.
    const overtimeMinutes = OVERTIME_PAY_CODES.reduce((n, code) => n + units(code).minutes, 0);

    const insuredDays = input.segments.reduce((n, g) => n + g.scheduledDays, 0);
    const employerSickDays = input.sickness.reduce((n, e) => n + e.employerDays, 0);
    const fundSickDays = input.sickness.reduce((n, e) => n + e.fundDays, 0);
    const unpaidLeaveDays = units('UNPAID_LEAVE').days;
    const paidDays = insuredDays - employerSickDays - fundSickDays - unpaidLeaveDays;
    const sorted = [...input.segments].sort((a, b) => a.from.localeCompare(b.from));
    const [first, last] = [sorted[0], sorted[sorted.length - 1]];
    if (!first || paidDays < 0 || employerSickDays + fundSickDays !== units('SICKNESS').days) problems.push('DAYS_DO_NOT_ADD_UP');
    if (problems.length > 0 || !person || !name || !activityCode || !s.activityRow || !first) return { record: null, problems };

    const monthEnd = new Date(Date.UTC(Number(s.periodLabel.slice(0, 4)), Number(s.periodLabel.slice(5, 7)), 0)).getUTCDate();
    const dayNumber = (day: string) => Number(day.slice(8, 10));
    const { totals } = figures;
    return {
        problems: [],
        record: {
            periodLabel: s.periodLabel, employerId: s.employerId, personId: person.personalIdentifier, personIdKind: person.identifierKind === 'EGN' ? '0' : '2', insuredType: '01',
            familyName: name.familyName, initials: name.initials,
            occupationGroup: input.worker.occupationGroup, activityCode, activityRow: s.activityRow,
            startDay: dayNumber(first.from) > 1 ? dayNumber(first.from) : null, endDay: dayNumber(last.to) < monthEnd ? dayNumber(last.to) : null,
            // Agreed hours are rounded up from half an hour.
            insuredDays, legalDailyHours: LEGAL_DAILY_HOURS, agreedDailyHours: Math.round(last.dailyMinutes / 60),
            paidDays, fundSickDays, unpaidLeaveDays, employerSickDays,
            hours: hoursOf(units('REGULAR').minutes + units('PAID_LEAVE').minutes + overtimeMinutes), overtimeHours: hoursOf(overtimeMinutes),
            sickHealthIncomeMinor: amount('sickness-health-base'), sickHealthRateBp: operand('employer:HEALTH:sickness', 'rateBp'),
            insurableIncomeMinor: totals.insurableBaseMinor,
            stateEmployerBp: rate('employer', 'PENSIONS', 'SICKNESS_MATERNITY', 'UNEMPLOYMENT'), stateEmployeeBp: rate('employee', 'PENSIONS', 'SICKNESS_MATERNITY', 'UNEMPLOYMENT'),
            healthEmployerBp: rate('employer', 'HEALTH'), healthEmployeeBp: rate('employee', 'HEALTH'), accidentBp: rate('employer', 'WORK_ACCIDENT'),
            pensionFundEmployerBp: rate('employer', 'UNIVERSAL_PENSION'), pensionFundEmployeeBp: rate('employee', 'UNIVERSAL_PENSION'),
            healthOnlyIncomeMinor: amount('unpaid-leave-health-base'), healthOnlyRateBp: operand('employee:HEALTH:unpaid-leave', 'rateBp'),
            grossPayMinor: totals.cashGrossMinor, taxableIncomeMinor: operand('tax-base', 'taxableCashMinor') + operand('tax-base', 'taxableBenefitsMinor'),
            incomeTaxMinor: totals.incomeTaxMinor, netPayMinor: totals.cashGrossMinor - totals.employeeContributionsMinor - totals.incomeTaxMinor,
        },
    };
}

/** The fields that say whose record it is, and of what. */
export function keyOf(r: D1Record): D1Key {
    return { periodLabel: r.periodLabel, employerId: r.employerId, personId: r.personId, personIdKind: r.personIdKind, insuredType: r.insuredType };
}

/** Half up to a cent, in whole numbers. */
const share = (minor: number, bp: number) => Math.floor((minor * bp + 5_000) / 10_000);

/**
 * What the record's own rates give on its incomes: what НАП compares
 * declaration 6 with. State insurance has one rate a side, so it is rounded
 * once a side.
 */
export function contributionsOf(r: D1Record): D6Amounts {
    const income = r.insurableIncomeMinor;
    return {
        ...ZERO_D6,
        stateInsuranceMinor: share(income, r.stateEmployerBp) + share(income, r.stateEmployeeBp) + share(income, r.accidentBp),
        universalPensionMinor: share(income, r.pensionFundEmployerBp) + share(income, r.pensionFundEmployeeBp),
        healthInsuranceMinor: share(income, r.healthEmployerBp) + share(income, r.healthEmployeeBp)
            + share(r.sickHealthIncomeMinor, r.sickHealthRateBp) + share(r.healthOnlyIncomeMinor, r.healthOnlyRateBp),
    };
}
