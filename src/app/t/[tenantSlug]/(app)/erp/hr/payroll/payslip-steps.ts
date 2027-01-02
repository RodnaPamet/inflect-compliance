/**
 * A payslip step in a sentence (Inflect Business P23.2): the code says which
 * sentence, the operands fill it in. The engine keeps codes and figures only,
 * so a payslip reads in the reader's own language. Pure.
 */
import type { PayslipLineCode } from '@/lib/erp/payroll/engine';
import type { PayslipLine, PayslipSection } from '@/lib/erp/payroll/types';
import { formatDate } from '@inflect/ui/lib/format-date';
import { nightRateText, payAmountText, rateText, type PayrollTranslate } from './payroll-ui';

export interface StepWords {
    readonly t: PayrollTranslate;
    readonly locale: string;
    /** Minutes as hours and minutes. */
    readonly duration: (minutes: number) => string;
}

type Operands = Readonly<Record<string, unknown>>;

/** Which sentence explains a step: some have more than one way to come about. */
function sentenceOf(line: PayslipLine, op: Operands): string | null {
    switch (line.code as PayslipLineCode) {
        case 'SALARY':
            return 'from' in op ? 'SALARY_PART' : 'SALARY';
        case 'PERMANENT_ALLOWANCE':
            return op.worked === op.full ? 'PERMANENT_ALLOWANCE_FULL' : 'PERMANENT_ALLOWANCE';
        case 'PAID_LEAVE':
        case 'UNUSED_LEAVE':
            if ('minimumWageMinor' in op) return 'LEAVE_MINIMUM';
            if ('yearScheduledDays' in op) return 'LEAVE_AGREED_YEAR';
            return 'agreedMonthlyMinor' in op ? 'LEAVE_AGREED' : 'baseDailyMinor' in op ? 'LEAVE_AVERAGE' : 'LEAVE';
        case 'EMPLOYER_SICK_PAY':
            // A reader who may not read medical details is not told the day.
            return 'onsetOn' in op ? 'EMPLOYER_SICK_PAY' : 'EMPLOYER_SICK_PAY_UNDATED';
        case 'BONUS':
        case 'NET_DEDUCTION':
            return null;
        case 'CHILD_RELIEF':
            return Number(op.disabledChildren) > 0 ? 'CHILD_RELIEF_DISABLED' : 'CHILD_RELIEF';
        case 'TAX_BASE':
            return 'untaxedSickPayMinor' in op ? 'TAX_BASE_SICK_PAY' : 'TAX_BASE';
        case 'NET_PAY':
            return 'voucherTaxMinor' in op ? 'NET_PAY_VOUCHERS' : 'NET_PAY';
        case 'CONTRIBUTION':
            return 'togetherMinor' in op ? 'CONTRIBUTION_TOGETHER' : 'CONTRIBUTION';
        case 'SICKNESS_HEALTH':
        case 'UNPAID_LEAVE_HEALTH':
            return 'CONTRIBUTION';
        default:
            return line.code;
    }
}

const RATES = /Bp$/;
const AMOUNTS = /Minor$/;
const MINUTES = new Set(['minutes', 'workedMinutes', 'dailyMinutes']);
const DAYS = new Set(['from', 'to', 'onsetOn']);

function operandText(name: string, value: unknown, { t, locale, duration }: StepWords): string | number {
    if (typeof value === 'number') {
        if (AMOUNTS.test(name)) return payAmountText(value, locale);
        if (RATES.test(name)) return rateText(value, locale);
        if (name === 'perHourMilli') return nightRateText(value, locale);
        if (MINUTES.has(name)) return duration(value);
        return value;
    }
    if (DAYS.has(name)) return formatDate(String(value));
    if (name === 'fund') return t(`erp.payroll.fund.${String(value)}`);
    return String(value ?? '');
}

/** The step's name and how it was worked out; no sentence where the name says it all. */
export function payslipStep(line: PayslipLine, words: StepWords): { label: string; how: string | null } {
    const op = line.operands as Operands;
    const values: Record<string, string | number> = Object.fromEntries(Object.entries(op).map(([name, value]) => [name, operandText(name, value, words)]));
    if (typeof op.worked === 'number' && typeof op.full === 'number' && op.full > 0) {
        values.share = new Intl.NumberFormat(words.locale, { style: 'percent', maximumFractionDigits: 2 }).format(op.worked / op.full);
    }
    const sentence = sentenceOf(line, op);
    const own = typeof op.label === 'string' && op.label !== '' ? op.label : null;
    return {
        label: own ?? payslipLineLabel(line, words.t, typeof op.fund === 'string' ? op.fund : null),
        how: sentence ? words.t(`erp.payroll.how.${sentence}`, values) : own ? words.t(`erp.payroll.line.${line.code}`) : null,
    };
}

/** A step's name from its code, or the fund where the step is a contribution. */
export function payslipLineLabel(line: { readonly code: string; readonly key: string }, t: PayrollTranslate, fund: string | null = null): string {
    if (line.code !== 'CONTRIBUTION') return t(`erp.payroll.line.${line.code}`);
    // `employee:PENSIONS`: who pays, then the fund.
    return t(`erp.payroll.fund.${fund ?? line.key.split(':')[1]}`);
}

export interface StepGroup {
    readonly section: PayslipSection;
    readonly lines: readonly PayslipLine[];
}

/** Steps under their headings, in the order they were calculated. */
export function stepGroups(lines: readonly PayslipLine[]): StepGroup[] {
    const groups: { section: PayslipSection; lines: PayslipLine[] }[] = [];
    for (const line of lines) {
        const last = groups[groups.length - 1];
        if (last?.section === line.section) last.lines.push(line);
        else groups.push({ section: line.section, lines: [line] });
    }
    return groups;
}
