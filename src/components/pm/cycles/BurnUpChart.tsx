'use client';

/**
 * A PM cycle's burn-up (Islestone module A6c; Islestone's
 * `components/cycles/BurnUpChart.tsx`, same licensor): scope and completed
 * items per day, drawn with the shared chart platform
 * (`@inflect/ui/components/ui/charts`: `TimeSeriesChart`, `Areas`, the axes),
 * and the same points as a table, the accessible fallback, behind a toggle.
 * The chart takes its x range from the data, so a current cycle is drawn from
 * its first day to today.
 *
 * It counts items, or sums points or hours when the cycle's team estimates in
 * them (A19b, Islestone's decision 259): the switch offers the measures the
 * server names, and the summary line says how many items in scope carry no
 * estimate. Hours arrive as minutes and are drawn as hours.
 *
 * As a dashboard's widget (A23d) it fills its place on the grid under its own
 * title, with the widget's buttons and a line saying what it is over.
 */
import { useTranslations } from 'next-intl';
import { useId, useMemo, useState, type ReactNode } from 'react';

import { Areas, TimeSeriesChart, XAxis, YAxis, type TimeSeriesDatum } from '@inflect/ui/components/ui/charts';
import { Heading } from '@inflect/ui/components/ui/typography';
import { FILL_CHART, FILL_TABLE } from '@/components/pm/analytics/ChartSection';
import { Button } from '@/components/ui/button';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { useDurationText } from '@/components/pm/work-items/fields/EstimateInput';
import type { BurnUpMeasureName, BurnUpPointData } from '@/lib/pm/work-items/types';

type Datum = TimeSeriesDatum<{ scope: number; completed: number; started: number }>;

const SCOPE_CLASS = 'text-content-muted';
const COMPLETED_CLASS = 'text-content-success';

export interface BurnUpChartProps {
    points: BurnUpPointData[];
    truncated?: boolean;
    loading?: boolean;
    /** What `points` count (A19b); items when left out. */
    measure?: BurnUpMeasureName;
    /** The measure the person chose, when it differs from the one shown while it loads. */
    selected?: BurnUpMeasureName;
    /** The measures the cycle offers; the switch shows when there is more than one. */
    measures?: readonly BurnUpMeasureName[];
    onMeasure?: (measure: BurnUpMeasureName) => void;
    /** The chosen measure was refused (the team stopped estimating in it). */
    unavailable?: boolean;
    /** A dashboard widget's title (A23d), in place of "Burn-up". */
    heading?: string;
    /** What a dashboard widget is over. */
    frame?: ReactNode;
    /** A dashboard widget's own buttons, at the end of the header. */
    actions?: ReactNode;
    /** Fill the parent's height (a dashboard widget's place on the grid). */
    fill?: boolean;
}

export function BurnUpChart({ points, truncated, loading, measure = 'items', selected, measures = ['items'], onMeasure, unavailable, heading, frame, actions, fill = false }: BurnUpChartProps) {
    const t = useTranslations('modules.pm.cycles.burnUp');
    const duration = useDurationText();
    // Hours arrive as minutes: drawn as hours, read in the table as "2h 30m".
    const scale = measure === 'hours' ? 1 / 60 : 1;
    const show = (n: number) => (measure === 'hours' ? duration(n) : String(n));
    const [asTable, setAsTable] = useState(false);
    const tableId = useId();
    const data = useMemo<Datum[]>(
        () => points.map((p) => ({ date: new Date(`${p.date}T00:00:00.000Z`), values: { scope: p.scope * scale, completed: p.completed * scale, started: p.started * scale } })),
        [points, scale],
    );
    const series = useMemo(
        () => [
            { id: 'scope', isActive: true, valueAccessor: (d: Datum) => d.values.scope, colorClassName: SCOPE_CLASS },
            { id: 'completed', isActive: true, valueAccessor: (d: Datum) => d.values.completed, colorClassName: COMPLETED_CLASS },
        ],
        [],
    );
    const last = points.at(-1);
    const summaryScope = measure === 'hours' ? duration(last?.scope ?? 0) : (last?.scope ?? 0);

    return (
        <section aria-labelledby={`${tableId}-title`} className={fill ? 'flex h-full min-h-0 flex-col gap-tight' : 'space-y-tight'} data-testid="pm-burn-up">
            <div className="flex flex-wrap items-center justify-between gap-tight">
                <Heading level={3} as="h2" id={`${tableId}-title`}>
                    {heading ?? t('title')}
                </Heading>
                <div className="flex flex-wrap items-center gap-default text-xs text-content-muted">
                    {measures.length > 1 && onMeasure && (
                        <ToggleGroup
                            ariaLabel={t('measure.label')}
                            options={measures.map((m) => ({ value: m, label: t(`measure.${m}`) }))}
                            selected={selected ?? measure}
                            selectAction={(v) => onMeasure(v as BurnUpMeasureName)}
                        />
                    )}
                    <span className="flex items-center gap-1">
                        <span aria-hidden className={`inline-block size-2 rounded-full bg-current ${SCOPE_CLASS}`} />
                        {t('scope')}
                    </span>
                    <span className="flex items-center gap-1">
                        <span aria-hidden className={`inline-block size-2 rounded-full bg-current ${COMPLETED_CLASS}`} />
                        {t('completed')}
                    </span>
                    {points.length > 0 && (
                        <Button
                            variant="ghost"
                            size="sm"
                            text={asTable ? t('showChart') : t('showTable')}
                            aria-controls={`${tableId}-table`}
                            aria-expanded={asTable}
                            onClick={() => setAsTable((v) => !v)}
                        />
                    )}
                    {actions}
                </div>
            </div>
            {frame && <p className="text-xs text-content-muted">{frame}</p>}
            {truncated && <p className="text-xs text-content-muted">{t('truncated')}</p>}
            {measure !== 'items' && last && (
                <p className="text-xs text-content-muted" data-testid="pm-burn-up-summary">
                    {last.unestimated ? t(`measure.summary.${measure}.some`, { scope: summaryScope, count: last.unestimated }) : t(`measure.summary.${measure}.all`, { scope: summaryScope })}
                </p>
            )}
            {unavailable && (
                <p role="status" className="text-xs text-content-muted">
                    {t('measure.unavailable')}
                </p>
            )}
            {loading ? (
                <p className="text-sm text-content-muted">{t('loading')}</p>
            ) : points.length === 0 ? (
                <p className="text-sm text-content-muted">{t('empty')}</p>
            ) : (
                <>
                    {!asTable && (
                        <div className={fill ? FILL_CHART : 'relative h-48 w-full'}>
                            <TimeSeriesChart
                                ariaLabel={t(`measure.aria.${measure}`, { scope: show(last?.scope ?? 0), completed: show(last?.completed ?? 0) })}
                                data={data}
                                series={series}
                                type="area"
                                tooltipContent={(d) =>
                                    t('tooltip', {
                                        scope: show(Math.round(d.values.scope / scale)),
                                        completed: show(Math.round(d.values.completed / scale)),
                                        started: show(Math.round(d.values.started / scale)),
                                    })
                                }
                            >
                                <YAxis showGridLines />
                                <XAxis />
                                <Areas
                                    seriesStyles={[
                                        { id: 'scope', lineClassName: SCOPE_CLASS },
                                        { id: 'completed', lineClassName: COMPLETED_CLASS },
                                    ]}
                                />
                            </TimeSeriesChart>
                        </div>
                    )}
                    <div id={`${tableId}-table`} className={asTable ? (fill ? FILL_TABLE : '') : 'sr-only'}>
                        <table className="w-full text-sm">
                            <caption className="sr-only">{t('caption')}</caption>
                            <thead>
                                <tr className="text-left text-xs text-content-muted">
                                    <th scope="col" className="py-1 pr-default font-medium">{t('date')}</th>
                                    <th scope="col" className="py-1 pr-default font-medium">{t('scope')}</th>
                                    <th scope="col" className="py-1 pr-default font-medium">{t('started')}</th>
                                    <th scope="col" className="py-1 pr-default font-medium">{t('completed')}</th>
                                    {measure !== 'items' && <th scope="col" className="py-1 font-medium">{t('measure.unestimated')}</th>}
                                </tr>
                            </thead>
                            <tbody>
                                {points.map((p) => (
                                    <tr key={p.date} className="border-t border-border-subtle">
                                        <th scope="row" className="py-1 pr-default text-left font-normal tabular-nums">{p.date}</th>
                                        <td className="py-1 pr-default tabular-nums">{show(p.scope)}</td>
                                        <td className="py-1 pr-default tabular-nums">{show(p.started)}</td>
                                        <td className="py-1 pr-default tabular-nums">{show(p.completed)}</td>
                                        {measure !== 'items' && <td className="py-1 tabular-nums">{p.unestimated ?? 0}</td>}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </>
            )}
        </section>
    );
}
