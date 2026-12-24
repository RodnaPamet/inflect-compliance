'use client';

/**
 * Executions a day by status (Islestone module A35e; Islestone's
 * `AutomationAnalyticsView.tsx`, sub-phase 5.1b, same licensor), as grouped bars
 * on the shared chart platform, with the same figures as a table.
 */
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { ChartSection, FiguresTable } from '@/components/pm/analytics/ChartSection';
import type { AutomationAnalyticsData } from '@/lib/pm/automation/types';
import { Bars, TimeSeriesChart, XAxis, YAxis, type TimeSeriesDatum } from '@inflect/ui/components/ui/charts';

type Datum = TimeSeriesDatum<{ succeeded: number; failed: number; skipped: number; other: number }>;
const SERIES = [
    { id: 'succeeded', className: 'text-content-success' },
    { id: 'failed', className: 'text-content-error' },
    { id: 'skipped', className: 'text-content-muted' },
    { id: 'other', className: 'text-content-info' },
] as const;
const LINES = SERIES.map((s) => ({ id: s.id, isActive: true, valueAccessor: (d: Datum) => d.values[s.id], colorClassName: s.className }));
const BARS = SERIES.map((s) => ({ id: s.id, barClassName: s.className }));

export function ExecutionsChart({ data, loading, failed }: { data: AutomationAnalyticsData | undefined; loading: boolean; failed: boolean }) {
    const t = useTranslations('modules.pm.automations.analytics.chart');
    const tSeries = useTranslations('modules.pm.automations.analytics.series');
    const points = useMemo<Datum[]>(
        () => (data?.executions ?? []).map(({ date, ...values }) => ({ date: new Date(`${date}T00:00:00.000Z`), values })),
        [data],
    );
    const summary = data && t('summary', { count: data.totalExecutions, days: data.windowDays });
    return (
        <ChartSection
            title={t('title')}
            testId="pm-automation-executions-chart"
            legend={SERIES.map((s) => ({ label: tSeries(s.id), className: s.className }))}
            summary={summary}
            loading={loading}
            failed={failed}
            tooLarge={null}
            empty={!!data && data.executions.length === 0}
            chart={() => (
                <div className="h-full w-full">
                    <TimeSeriesChart ariaLabel={summary} data={points} series={LINES} type="bar" tooltipContent={(d) => t('tooltip', d.values)}>
                        <YAxis showGridLines />
                        <XAxis />
                        <Bars seriesStyles={BARS} />
                    </TimeSeriesChart>
                </div>
            )}
            table={() => (
                <FiguresTable
                    caption={t('caption')}
                    columns={[t('day'), ...SERIES.map((s) => tSeries(s.id))]}
                    rows={(data?.executions ?? []).map((d) => [d.date, d.succeeded, d.failed, d.skipped, d.other] as const)}
                />
            )}
        />
    );
}
