'use client';

/**
 * Cumulative flow (Islestone module A22c; Islestone's
 * `components/analytics/charts/FlowChart.tsx`, same licensor): the items in
 * scope at each day's end by state category, Done counted from the window's
 * first day, drawn as stacked areas on the shared chart platform (each band a
 * cumulative series, the widest first) with the same days as a table.
 */
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { Areas, TimeSeriesChart, XAxis, YAxis, type TimeSeriesDatum } from '@inflect/ui/components/ui/charts';
import type { FlowResponse } from '@/lib/pm/analytics/types';

import type { AnalyticsRead } from './use-analytics';
import { ChartSection, FiguresTable, type SectionOverrides } from './ChartSection';

type Bands = { backlog: number; unstarted: number; started: number; done: number };
type Datum = TimeSeriesDatum<Bands>;

const BANDS = [
    { id: 'backlog', className: 'text-content-subtle' },
    { id: 'unstarted', className: 'text-content-muted' },
    { id: 'started', className: 'text-content-info' },
    { id: 'done', className: 'text-content-success' },
] as const;

export function FlowChart({ read, section }: { read: AnalyticsRead<FlowResponse>; section?: SectionOverrides }) {
    const t = useTranslations('modules.pm.analytics.flow');
    const data = read.data;
    // Cumulative from the bottom (Done) up, so each band's top is its series.
    const points = useMemo<Datum[]>(
        () =>
            (data?.days ?? []).map((d) => ({
                date: new Date(`${d.date}T00:00:00.000Z`),
                values: { done: d.done, started: d.done + d.started, unstarted: d.done + d.started + d.unstarted, backlog: d.done + d.started + d.unstarted + d.backlog },
            })),
        [data],
    );
    const series = useMemo(() => BANDS.map((b) => ({ id: b.id, isActive: true, valueAccessor: (d: Datum) => d.values[b.id], colorClassName: b.className })), []);
    const last = data?.days.at(-1);
    const summary = data && last ? t('summary', { items: data.items, backlog: last.backlog, unstarted: last.unstarted, started: last.started, done: last.done }) : undefined;
    return (
        <ChartSection
            title={t('title')}
            testId="pm-analytics-flow"
            legend={BANDS.map((b) => ({ label: t(`band.${b.id}`), className: b.className }))}
            summary={summary}
            loading={read.isLoading && !data}
            failed={!!read.error}
            tooLarge={read.tooLarge}
            empty={!!data && data.days.length === 0}
            {...section}
            chart={() => (
                <div className="h-full w-full">
                    <TimeSeriesChart
                        ariaLabel={summary}
                        data={points}
                        series={series}
                        type="area"
                        tooltipContent={(d) =>
                            t('tooltip', {
                                backlog: d.values.backlog - d.values.unstarted,
                                unstarted: d.values.unstarted - d.values.started,
                                started: d.values.started - d.values.done,
                                done: d.values.done,
                            })
                        }
                    >
                        <YAxis showGridLines />
                        <XAxis />
                        <Areas seriesStyles={BANDS.map((b) => ({ id: b.id, lineClassName: b.className }))} />
                    </TimeSeriesChart>
                </div>
            )}
            table={() => (
                <FiguresTable
                    caption={t('caption')}
                    columns={[t('date'), t('band.backlog'), t('band.unstarted'), t('band.started'), t('band.done')]}
                    rows={(data?.days ?? []).map((d) => [d.date, d.backlog, d.unstarted, d.started, d.done] as const)}
                />
            )}
        />
    );
}
