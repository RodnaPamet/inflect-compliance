'use client';

/** How a duty's period is written on the deadlines page. */
import { useCallback } from 'react';
import { useLocale } from 'next-intl';
import { formatDate } from '@inflect/ui/lib/format-date';
import { dutyPeriodText } from '@/lib/erp/duties/duties-ui';
import { useErpT } from '../_shared/use-erp-ui';

export function useDutyPeriod(): (period: string) => string {
    const t = useErpT();
    const locale = useLocale();
    return useCallback((period: string) => dutyPeriodText(period, locale, t, formatDate), [locale, t]);
}
