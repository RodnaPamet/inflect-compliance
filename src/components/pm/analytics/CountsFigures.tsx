'use client';

/**
 * The counts (Islestone module A22c; Islestone's
 * `components/analytics/charts/CountsFigures.tsx`, same licensor; its owner
 * decision 311): open and started items now, and the items done and created
 * in the window, as figures.
 */
import { useTranslations } from 'next-intl';

import type { CountsResponse } from '@/lib/pm/analytics/types';

import type { AnalyticsRead } from './use-analytics';

export function CountsFigures({ read }: { read: AnalyticsRead<CountsResponse> }) {
    const tCounts = useTranslations('modules.pm.analytics.counts');
    const tChart = useTranslations('modules.pm.analytics.chart');
    const { data } = read;
    if (read.tooLarge) {
        return (
            <p role="status" className="text-sm text-content-muted" data-testid="pm-analytics-counts-too-large">
                {tChart(`tooLarge.${read.tooLarge.what}`, { count: read.tooLarge.count, limit: read.tooLarge.limit })}
            </p>
        );
    }
    if (read.error) {
        return (
            <p role="alert" className="text-sm text-content-error">
                {tChart('failed')}
            </p>
        );
    }
    const figures = [
        ['open', data?.open],
        ['started', data?.started],
        ['done', data?.doneInWindow],
        ['created', data?.createdInWindow],
    ] as const;
    return (
        <dl className="grid grid-cols-2 gap-default md:grid-cols-4" data-testid="pm-analytics-counts">
            {figures.map(([key, value]) => (
                <div key={key} className="rounded-lg border border-border-subtle p-3">
                    <dt className="text-xs text-content-muted">{tCounts(key)}</dt>
                    <dd className="text-2xl font-semibold tabular-nums text-content-emphasis" data-testid={`pm-analytics-count-${key}`}>
                        {value ?? '–'}
                    </dd>
                </div>
            ))}
        </dl>
    );
}
