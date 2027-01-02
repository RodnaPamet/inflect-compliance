/**
 * A contract version while it is being typed (Inflect Business P22.1), and
 * the terms the API takes once it is whole. Pure.
 *
 * The pay is text throughout, a decimal and never a float, and is only in the
 * draft of somebody who may read it.
 */
import type { HoursBasis } from '@/lib/erp/hr/register-codes';
import { isSalaryText } from '@/lib/erp/hr/register-record';
import type { ContractBasis, ContractTermsInput, ContractVersionView } from '@/lib/erp/hr/wire';
import { hoursOfMinutes, minuteOfTime, minutesOfHours, timeOfMinute, wholeNumber } from './hr-ui';

export interface ContractDraft {
    signedOn: string;
    effectiveFrom: string;
    positionTitle: string;
    occupationCode: string;
    contractBasis: ContractBasis;
    termEndsOn: string;
    workDays: number[];
    dailyHours: string;
    startTime: string;
    breakMinutes: string;
    annualLeaveDays: string;
    /** The register's own codes, each empty until somebody knows it. */
    registerBasis: string;
    activityCode: string;
    workplaceCode: string;
    hoursBasis: HoursBasis | '';
    baseSalary: string;
    salaryCurrency: string;
}

/** A new contract: the working week and leave the Labour Code starts from. */
export const EMPTY_CONTRACT: ContractDraft = {
    signedOn: '',
    effectiveFrom: '',
    positionTitle: '',
    occupationCode: '',
    contractBasis: 'INDEFINITE',
    termEndsOn: '',
    workDays: [1, 2, 3, 4, 5],
    dailyHours: '8',
    startTime: '09:00',
    breakMinutes: '60',
    annualLeaveDays: '20',
    registerBasis: '',
    activityCode: '',
    workplaceCode: '',
    hoursBasis: '',
    baseSalary: '',
    salaryCurrency: 'EUR',
};

/** The draft a change starts from. An amendment is signed and effective on days of its own, so those start empty. */
export function draftOf(version: ContractVersionView, keepDays: boolean): ContractDraft {
    return {
        signedOn: keepDays ? version.signedOn : '',
        effectiveFrom: keepDays ? version.effectiveFrom : '',
        positionTitle: version.positionTitle,
        occupationCode: version.occupationCode,
        contractBasis: version.contractBasis,
        termEndsOn: version.termEndsOn ?? '',
        workDays: [...version.workDays],
        dailyHours: hoursOfMinutes(version.dailyMinutes),
        startTime: timeOfMinute(version.startMinute),
        breakMinutes: String(version.breakMinutes),
        annualLeaveDays: String(version.annualLeaveDays),
        // A change rests on a ground of its own.
        registerBasis: keepDays ? (version.registerBasis ?? '') : '',
        activityCode: version.activityCode ?? '',
        workplaceCode: version.workplaceCode ?? '',
        hoursBasis: version.hoursBasis ?? '',
        baseSalary: '',
        salaryCurrency: 'EUR',
    };
}

/** What is wrong with a draft, as the last part of a message key. */
export type ContractProblem =
    | 'signedOn'
    | 'effectiveFrom'
    | 'positionTitle'
    | 'occupationCode'
    | 'termMissing'
    | 'workDays'
    | 'dailyHours'
    | 'startTime'
    | 'breakMinutes'
    | 'annualLeaveDays'
    | 'activityCode'
    | 'workplaceCode'
    | 'baseSalary';

/** The terms a draft names, or the first thing wrong with it. The server decides everything again. */
export function termsOf(draft: ContractDraft, pay: 'required' | 'optional' | 'hidden'): { terms: ContractTermsInput } | { problem: ContractProblem } {
    const dailyMinutes = minutesOfHours(draft.dailyHours);
    const startMinute = minuteOfTime(draft.startTime);
    const breakMinutes = wholeNumber(draft.breakMinutes, 480);
    const annualLeaveDays = wholeNumber(draft.annualLeaveDays, 366);
    const salary = draft.baseSalary.trim().replace(',', '.');
    if (!draft.signedOn) return { problem: 'signedOn' };
    if (!draft.effectiveFrom) return { problem: 'effectiveFrom' };
    if (!draft.positionTitle.trim()) return { problem: 'positionTitle' };
    if (!/^\d{8}$/.test(draft.occupationCode.trim())) return { problem: 'occupationCode' };
    if (draft.contractBasis === 'FIXED_TERM' && !draft.termEndsOn) return { problem: 'termMissing' };
    if (draft.workDays.length === 0) return { problem: 'workDays' };
    if (dailyMinutes === null) return { problem: 'dailyHours' };
    if (startMinute === null) return { problem: 'startTime' };
    if (breakMinutes === null) return { problem: 'breakMinutes' };
    if (annualLeaveDays === null) return { problem: 'annualLeaveDays' };
    if (!/^(\d{4})?$/.test(draft.activityCode.trim())) return { problem: 'activityCode' };
    if (!/^(\d{5})?$/.test(draft.workplaceCode.trim())) return { problem: 'workplaceCode' };
    if (pay === 'required' ? !isSalaryText(salary) : pay === 'optional' && salary !== '' && !isSalaryText(salary)) return { problem: 'baseSalary' };
    return {
        terms: {
            signedOn: draft.signedOn,
            effectiveFrom: draft.effectiveFrom,
            positionTitle: draft.positionTitle.trim(),
            occupationCode: draft.occupationCode.trim(),
            contractBasis: draft.contractBasis,
            termEndsOn: draft.contractBasis === 'FIXED_TERM' ? draft.termEndsOn : null,
            workDays: [...draft.workDays].sort((a, b) => a - b),
            dailyMinutes,
            startMinute,
            breakMinutes,
            annualLeaveDays,
            registerBasis: draft.registerBasis || null,
            activityCode: draft.activityCode.trim() || null,
            workplaceCode: draft.workplaceCode.trim() || null,
            hoursBasis: draft.hoursBasis || null,
            // Absent keeps the former pay, which is also what somebody who may not read it sends.
            ...(pay !== 'hidden' && salary !== '' ? { baseSalary: salary, salaryCurrency: draft.salaryCurrency } : {}),
        },
    };
}
