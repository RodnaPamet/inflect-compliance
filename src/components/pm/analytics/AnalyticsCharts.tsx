'use client';

/**
 * Every chart of the Analytics page (Islestone module A22c), each its own
 * read over the same filters and window: the counts, throughput, cycle time,
 * lead time, cumulative flow, the burn-up and time waiting. The page loads
 * this file on its own (`next/dynamic`), so the chart libraries are in no
 * other page's first load.
 *
 * The burn-up is the cycle page's chart (`cycles/BurnUpChart.tsx`) over any
 * scope. Counting items it is the flow's own read (one request for both); in
 * points or hours, which the server offers when the scope is one team that
 * estimates in them, it is a read of its own.
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { BurnUpChart } from '@/components/pm/cycles/BurnUpChart';
import type { WorkItemListFilters } from '@/components/pm/work-items/data/list-filters';
import type { AnalyticsMeasure } from '@/lib/pm/analytics/types';
import { formatDateRange } from '@inflect/ui/lib/format-date';

import { ChartSection } from './ChartSection';
import { CountsFigures } from './CountsFigures';
import { CycleTimeChart, LeadTimeChart } from './DurationCharts';
import { FlowChart } from './FlowChart';
import { ThroughputChart } from './ThroughputChart';
import { TimeWaitingChart } from './TimeWaitingChart';
import { useAnalytics, type AnalyticsWindow } from './use-analytics';

function BurnUp({ filters, window }: { filters: WorkItemListFilters; window: AnalyticsWindow }) {
    const t = useTranslations('modules.pm.analytics');
    const [chosen, setChosen] = useState<AnalyticsMeasure>('items');
    const items = useAnalytics('flow', filters, window, { burnUp: '1' });
    const offered = items.data?.burnUp?.measures ?? ['items'];
    // A filter that leaves the team behind leaves its unit behind too.
    const measure = offered.includes(chosen) ? chosen : 'items';
    const read = useAnalytics('flow', filters, window, { burnUp: '1', measure: measure === 'items' ? undefined : measure });
    const burnUp = read.data?.burnUp;
    if (!burnUp || burnUp.points.length === 0) {
        return (
            <ChartSection
                title={t('burnUp.title')}
                testId="pm-analytics-burn-up"
                loading={read.isLoading && !read.data}
                failed={!!read.error}
                tooLarge={read.tooLarge}
                empty
                chart={() => null}
                table={() => null}
            />
        );
    }
    return (
        <div className="rounded-lg border border-border-subtle p-4">
            <BurnUpChart points={burnUp.points} measure={burnUp.measure} selected={measure} measures={burnUp.measures} onMeasure={setChosen} />
        </div>
    );
}

export interface AnalyticsChartsProps {
    filters: WorkItemListFilters;
    window: AnalyticsWindow;
    /** The workspace calendar's zone; a scope of one team is read in its own, which the answers name. */
    timeZone: string;
}

export function AnalyticsCharts({ filters, window, timeZone }: AnalyticsChartsProps) {
    const t = useTranslations('modules.pm.analytics');
    const counts = useAnalytics('counts', filters, window);
    const throughput = useAnalytics('throughput', filters, window);
    const cycle = useAnalytics('durations', filters, window);
    const lead = useAnalytics('durations', filters, window, { measure: 'lead' });
    const flow = useAnalytics('flow', filters, window, { burnUp: '1' });
    const waiting = useAnalytics('waiting', filters, window);
    return (
        <div className="h-full min-h-0 space-y-default overflow-y-auto">
            <p className="text-xs text-content-muted" data-testid="pm-analytics-frame">
                {t('frame', { range: formatDateRange(window.from, window.to), timeZone: counts.data?.timeZone ?? timeZone })}
            </p>
            <CountsFigures read={counts} />
            <div className="grid grid-cols-1 gap-default xl:grid-cols-2">
                <ThroughputChart read={throughput} />
                <CycleTimeChart read={cycle} />
                <LeadTimeChart read={lead} />
                <FlowChart read={flow} />
                <BurnUp filters={filters} window={window} />
                <TimeWaitingChart read={waiting} />
            </div>
        </div>
    );
}
