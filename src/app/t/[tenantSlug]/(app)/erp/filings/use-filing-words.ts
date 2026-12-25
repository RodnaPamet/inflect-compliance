'use client';

/** How a filing's period and its days are written on every filing screen (Inflect Business P19). */
import { useCallback } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { filingPeriodText } from '@/lib/erp/filing/filing-ui';
import { formatDate } from '@inflect/ui/lib/format-date';

/** A year or a month reads as it is; a requested span of days as its two ends. Inside a sentence Bulgarian writes a month in lower case. */
export function useFilingPeriod(): (periodLabel: string, inSentence?: boolean) => string {
    const locale = useLocale();
    return useCallback(
        (periodLabel: string, inSentence = false) => {
            const text = filingPeriodText(periodLabel, locale, formatDate).replace(/ г\.$/, '\u00a0г.');
            return inSentence && locale === 'bg' ? text.charAt(0).toLocaleLowerCase(locale) + text.slice(1) : text;
        },
        [locale],
    );
}

/** From a day to a day, or from a day on. */
export function useFilingSpan(): (from: string, to: string | null) => string {
    const t = useTranslations('modules');
    return useCallback(
        (from: string, to: string | null) =>
            to ? t('erp.filings.span', { from: formatDate(from), to: formatDate(to) }) : t('erp.filings.spanOpen', { from: formatDate(from) }),
        [t],
    );
}
