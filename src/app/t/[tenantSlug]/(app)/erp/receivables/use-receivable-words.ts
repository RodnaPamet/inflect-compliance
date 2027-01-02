'use client';

/** The words the receivables page, its sheet and its windows share: an amount, a half-year, and why there is no interest. */
import { useCallback } from 'react';
import { useLocale } from 'next-intl';
import { bankAmountText } from '@/lib/erp/bank-ui';
import { halfYearParts, rateText } from '@/lib/erp/collection-ui';
import { useErpT } from '../_shared/use-erp-ui';

export function useReceivableWords() {
    const t = useErpT();
    const locale = useLocale();
    const halfYear = useCallback((fromDay: string) => {
        const { half, year } = halfYearParts(fromDay);
        return t(`erp.receivables.half.${half}`, { year });
    }, [t]);
    const amount = useCallback((text: string, currency: string) => bankAmountText(text, currency, locale), [locale]);
    const rate = useCallback((text: string) => rateText(text, locale), [locale]);
    return { t, halfYear, amount, rate };
}
