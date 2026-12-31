'use client';

/**
 * The forecast sheet's two charts, each with its table (Islestone module
 * A23c; Islestone's `forecast/ForecastPanel.tsx`, sub-phase 3.6c, same
 * licensor; its owner decision 324): the distribution of the trials and
 * "Chance finished by". A file of its own, loaded when the sheet opens
 * (`next/dynamic`), so the page that shows a forecast's dates carries no
 * chart library.
 */
import { useTranslations } from 'next-intl';

import { formatDate, formatDateCompact } from '@inflect/ui/lib/format-date';
import { chancePercent, LIKELY } from '@/lib/pm/analytics/chance';
import type { ForecastResponse } from '@/lib/pm/analytics/types';

import { ChartSection, FiguresTable } from '../ChartSection';
import { ChanceByDateCurve } from './ChanceByDateCurve';
import { ForecastHistogram } from './ForecastHistogram';

const READY = { loading: false, failed: false, tooLarge: null } as const;

export function ForecastCharts({ f }: { f: ForecastResponse }) {
    const tHist = useTranslations('modules.pm.analytics.forecast.histogram');
    const tCurve = useTranslations('modules.pm.analytics.forecast.curve');
    const tMarks = useTranslations('modules.pm.analytics.forecast.likely');
    const { histogram, likely } = f;
    if (!histogram || !likely) return null;
    const curve = f.curve ?? [];
    const due = f.due && !f.due.passed ? f.due.date : null;
    const marks = [
        ...LIKELY.filter((p) => !likely[p].beyond).map((p) => ({ date: likely[p].date, label: tMarks(p) })),
        ...(due ? [{ date: due, label: tCurve('due', { date: formatDateCompact(due) }), due: true }] : []),
    ];
    const unit = histogram.resolution === 'week' ? 'week' : 'day';
    return (
        <div className="grid gap-default">
            <ChartSection
                {...READY}
                title={tHist('title')}
                testId="pm-forecast-histogram-section"
                summary={histogram.beyond > 0 ? tHist('beyond', { count: histogram.beyond }) : tHist(`summary.${unit}`)}
                empty={histogram.buckets.length === 0}
                chart={() => <ForecastHistogram histogram={histogram} trials={f.trials} dueDate={due} ariaLabel={tHist('aria', { trials: f.trials, buckets: histogram.buckets.length })} />}
                table={() => (
                    <FiguresTable
                        caption={tHist(`caption.${unit}`)}
                        columns={[tHist('from'), tHist('to'), tHist('trials')]}
                        rows={histogram.buckets.map((b) => [formatDate(b.start), formatDate(b.end), b.trials] as const)}
                    />
                )}
            />
            <ChartSection
                {...READY}
                title={tCurve('title')}
                testId="pm-forecast-curve-section"
                empty={curve.length === 0}
                chart={() => (
                    <ChanceByDateCurve
                        points={curve.map((c) => ({ date: c.date, share: c.finished / f.trials }))}
                        marks={marks}
                        ariaLabel={tCurve('aria', { p50: formatDate(likely.p50.date), p85: formatDate(likely.p85.date) })}
                    />
                )}
                table={() => (
                    <FiguresTable
                        caption={tCurve('caption')}
                        columns={[tCurve('date'), tCurve('chance')]}
                        rows={curve.map((c) => [formatDate(c.date), tCurve('percent', { value: chancePercent(c.finished, f.trials) })] as const)}
                    />
                )}
            />
        </div>
    );
}
