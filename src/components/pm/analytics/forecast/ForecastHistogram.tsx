'use client';

/**
 * The forecast's distribution (Islestone module A23c; Islestone's
 * `components/analytics/charts/ForecastHistogram.tsx`, sub-phase 3.6c, same
 * licensor, itself made from Platform's
 * `components/ui/charts/ale-histogram.tsx`): how many of the trials finish on
 * each working day (or ISO week, past 92 days), with the scope's due date as
 * a dashed line. Platform's chart is decades of currency, so the module keeps
 * its own small one: the same focusable buckets, each naming its days and its
 * count, on the shared tokens.
 */
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import { AxisBottom, AxisLeft } from '@visx/axis';
import { Group } from '@visx/group';
import { ParentSize } from '@visx/responsive';
import { scaleBand, scaleLinear } from '@visx/scale';

import { formatDate, formatDateCompact } from '@inflect/ui/lib/format-date';
import type { ForecastResponse } from '@/lib/pm/analytics/types';

const MARGIN = { top: 18, right: 16, bottom: 28, left: 52 };
const BAR_CLASS = 'text-content-info';
const DUE_CLASS = 'text-content-error';
const TICK_LABEL = { className: 'fill-content-muted text-xs' };

type Histogram = NonNullable<ForecastResponse['histogram']>;

interface HistogramProps {
    histogram: Histogram;
    trials: number;
    /** The scope's due date, when it is still ahead. */
    dueDate: string | null;
}

/** Where the due date stands among the buckets: the one holding it, else the next one after it; past them all, nowhere. */
export function dueBucketOf(buckets: Histogram['buckets'], dueDate: string | null): { start: string; within: boolean } | null {
    if (!dueDate) return null;
    const bucket = buckets.find((b) => dueDate <= b.end);
    return bucket ? { start: bucket.start, within: bucket.start <= dueDate } : null;
}

function Inner({ histogram, trials, dueDate, width, height }: HistogramProps & { width: number; height: number }) {
    const t = useTranslations('modules.pm.analytics.forecast.histogram');
    const innerW = Math.max(0, width - MARGIN.left - MARGIN.right);
    const innerH = Math.max(0, height - MARGIN.top - MARGIN.bottom);
    const buckets = histogram.buckets;
    const x = useMemo(() => scaleBand({ domain: buckets.map((b) => b.start), range: [0, innerW], padding: 0.15 }), [buckets, innerW]);
    const maxCount = buckets.reduce((m, b) => Math.max(m, b.trials), 0);
    const y = useMemo(() => scaleLinear({ domain: [0, Math.max(1, maxCount)], range: [innerH, 0], nice: true }), [maxCount, innerH]);
    const days = (b: Histogram['buckets'][number]) => (b.start === b.end ? formatDate(b.start) : t('range', { from: formatDateCompact(b.start), to: formatDate(b.end) }));
    const label = (b: Histogram['buckets'][number]) => t('bucket', { when: days(b), trials: b.trials, share: Math.round((b.trials / trials) * 1000) / 10 });
    const due = dueBucketOf(buckets, dueDate);
    const dueX = due ? (x(due.start) ?? 0) + (due.within ? x.bandwidth() : 0) : null;
    const step = Math.max(1, Math.ceil(buckets.length / Math.max(2, Math.floor(innerW / 70))));
    return (
        <svg width={width} height={height} className="overflow-visible">
            <Group left={MARGIN.left} top={MARGIN.top}>
                <g role="list" aria-label={t('buckets')}>
                    {buckets.map((b) => (
                        <g
                            key={b.start}
                            role="listitem"
                            tabIndex={b.trials > 0 ? 0 : -1}
                            aria-label={label(b)}
                            data-testid="pm-forecast-histogram-bucket"
                            className="focus:outline-none focus-visible:opacity-70"
                        >
                            <title>{label(b)}</title>
                            <rect x={x(b.start)} y={y(b.trials)} width={x.bandwidth()} height={innerH - y(b.trials)} className={BAR_CLASS} fill="currentColor" fillOpacity={0.8} rx={2} />
                        </g>
                    ))}
                </g>
                {dueX !== null && (
                    <g data-testid="pm-forecast-histogram-due">
                        <line x1={dueX} x2={dueX} y1={0} y2={innerH} className={DUE_CLASS} stroke="currentColor" strokeWidth={1.5} strokeDasharray="4 3" />
                        <text x={dueX} y={-6} textAnchor="middle" className="fill-content-muted text-xs">
                            {t('due', { date: formatDateCompact(dueDate) })}
                        </text>
                    </g>
                )}
                <AxisLeft scale={y} numTicks={4} stroke="currentColor" tickStroke="currentColor" tickLabelProps={TICK_LABEL} />
                <AxisBottom
                    top={innerH}
                    scale={x}
                    tickValues={buckets.filter((_, i) => i % step === 0).map((b) => b.start)}
                    tickFormat={(v) => formatDateCompact(String(v))}
                    stroke="currentColor"
                    tickStroke="currentColor"
                    tickLabelProps={TICK_LABEL}
                />
            </Group>
        </svg>
    );
}

export function ForecastHistogram({ ariaLabel, ...chart }: HistogramProps & { ariaLabel: string }) {
    return (
        <div className="h-full w-full" role="group" aria-label={ariaLabel} data-testid="pm-forecast-histogram">
            <ParentSize>{({ width, height }) => (width > 0 && height > 0 && chart.histogram.buckets.length > 0 ? <Inner {...chart} width={width} height={height} /> : null)}</ParentSize>
        </div>
    );
}
