'use client';

/**
 * Minutes as hours on the workload pages (Islestone module A21c; Islestone's
 * `hoursText`, sub-phase 3.5a, same licensor): "40h", "37h 30m", whole minutes
 * and never rounded, in the reader's language, and no hours as "0h" beside a
 * capacity, where a duration elsewhere reads "0m".
 */
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';

import { useDurationText } from '@/components/pm/work-items/fields/EstimateInput';

export function useHoursText(): (minutes: number) => string {
    const tDuration = useTranslations('modules.pm.workItems.estimate.duration');
    const duration = useDurationText();
    return useCallback((minutes) => (minutes === 0 ? tDuration('hours', { hours: 0 }) : duration(minutes)), [duration, tDuration]);
}
