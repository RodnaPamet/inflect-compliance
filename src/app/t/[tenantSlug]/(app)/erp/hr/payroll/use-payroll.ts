'use client';

/** Hooks the payroll screens share (Inflect Business P23). */
import { useMemo } from 'react';
import { useLocale } from 'next-intl';
import { useDurationText } from '../_time/use-hr-time';
import { useHrT } from '../use-hr-ui';
import { payAmountText, payDifferenceText } from './payroll-ui';
import type { StepWords } from './payslip-steps';

export interface PayrollWords extends StepWords {
    readonly amount: (minor: number) => string;
    readonly difference: (minor: number) => string;
}

/** The translator, and amounts and hours in the reader's locale. */
export function usePayrollWords(): PayrollWords {
    const t = useHrT();
    const locale = useLocale();
    const duration = useDurationText();
    return useMemo(
        () => ({ t, locale, duration, amount: (minor) => payAmountText(minor, locale), difference: (minor) => payDifferenceText(minor, locale) }),
        [t, locale, duration],
    );
}
