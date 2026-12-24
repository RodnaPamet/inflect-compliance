'use client';

/**
 * One analytics chart with its table (Islestone module A22c, A23d;
 * Islestone's `components/analytics/charts/ChartSection.tsx`, same licensor).
 * The section holds the heading, the legend, the table switch and the states
 * every read has: loading, failed, too large to draw (the count, never a cut
 * chart) and nothing to draw. The table is always in the document (`sr-only`
 * while the chart shows), so a screen reader reads the numbers either way.
 * A dashboard widget (A23d) fills its place on the grid and brings its own
 * title, buttons and a line saying what it is over.
 */
import { useTranslations } from 'next-intl';
import { useId, useState, type ReactNode } from 'react';

import { Heading } from '@inflect/ui/components/ui/typography';
import { Button } from '@/components/ui/button';
import type { AnalyticsTooLargeDetails } from '@/lib/pm/analytics/types';

export interface LegendEntry {
    label: string;
    className: string;
}

export interface ChartSectionProps {
    title: string;
    testId: string;
    legend?: readonly LegendEntry[];
    /** What the measure is, under the heading. */
    about?: string;
    /** A line under the heading: a summary of the figures. */
    summary?: ReactNode;
    loading: boolean;
    failed: boolean;
    tooLarge: AnalyticsTooLargeDetails | null;
    empty: boolean;
    /** The chart, labelled by the caller with a summary of its figures. */
    chart: () => ReactNode;
    /** The chart's height in pixels when it grows with its rows (time waiting); it scrolls past a screenful. */
    chartHeight?: number;
    /** The same figures as a table, with its own caption. */
    table: () => ReactNode;
    /** A dashboard widget's own buttons (its settings and removal), at the end of the header. */
    actions?: ReactNode;
    /** Fill the parent's height (a widget's place on the grid) rather than a fixed chart height. */
    fill?: boolean;
    /** What a dashboard widget is over: its window and scope. */
    frame?: ReactNode;
}

/** What a dashboard widget changes about a chart's section (A23d). */
export type SectionOverrides = Partial<Pick<ChartSectionProps, 'title' | 'testId' | 'actions' | 'fill' | 'frame'>>;

/**
 * A chart's place in a section that fills its parent. Below `md` the grid is a
 * stack whose tiles have no height of their own, so the chart keeps one.
 */
export const FILL_CHART = 'relative min-h-0 w-full flex-1 max-md:h-56 max-md:flex-none';
export const FILL_TABLE = 'min-h-0 flex-1 overflow-auto max-md:max-h-80';

export function ChartSection({ title, testId, legend = [], about, summary, loading, failed, tooLarge, empty, chart, chartHeight, table, actions, fill = false, frame }: ChartSectionProps) {
    const t = useTranslations('modules.pm.analytics.chart');
    const [asTable, setAsTable] = useState(false);
    const id = useId();
    const ready = !loading && !failed && !tooLarge && !empty;
    return (
        <section
            aria-labelledby={`${id}-title`}
            className={`rounded-lg border border-border-subtle p-4 ${fill ? 'flex h-full min-h-0 flex-col gap-tight overflow-hidden bg-bg-default' : 'space-y-tight'}`}
            data-testid={testId}
        >
            <div className="flex flex-wrap items-center justify-between gap-tight">
                <Heading level={3} as="h2" id={`${id}-title`}>
                    {title}
                </Heading>
                <div className="flex flex-wrap items-center gap-default text-xs text-content-muted">
                    {legend.map((l) => (
                        <span key={l.label} className="flex items-center gap-1">
                            <span aria-hidden className={`inline-block size-2 rounded-full bg-current ${l.className}`} />
                            {l.label}
                        </span>
                    ))}
                    {ready && (
                        <Button
                            variant="ghost"
                            size="sm"
                            text={asTable ? t('showChart') : t('showTable')}
                            aria-controls={`${id}-table`}
                            aria-expanded={asTable}
                            onClick={() => setAsTable((v) => !v)}
                        />
                    )}
                    {actions}
                </div>
            </div>
            {frame && <p className="text-xs text-content-muted">{frame}</p>}
            {about && <p className="text-xs text-content-muted">{about}</p>}
            {summary && ready && <p className="text-xs text-content-muted">{summary}</p>}
            {loading ? (
                <p className="text-sm text-content-muted">{t('loading')}</p>
            ) : failed ? (
                <p role="alert" className="text-sm text-content-error">
                    {t('failed')}
                </p>
            ) : tooLarge ? (
                <p role="status" className="text-sm text-content-muted" data-testid={`${testId}-too-large`}>
                    {t(`tooLarge.${tooLarge.what}`, { count: tooLarge.count, limit: tooLarge.limit })}
                </p>
            ) : empty ? (
                <p className="text-sm text-content-muted">{t('empty')}</p>
            ) : (
                <>
                    {!asTable &&
                        (chartHeight === undefined ? (
                            <div className={fill ? FILL_CHART : 'relative h-56 w-full'}>{chart()}</div>
                        ) : (
                            <div className={fill ? FILL_TABLE : 'max-h-96 overflow-y-auto'}>
                                <div className="relative w-full" style={{ height: chartHeight }}>
                                    {chart()}
                                </div>
                            </div>
                        ))}
                    <div id={`${id}-table`} className={asTable ? (fill ? FILL_TABLE : 'max-h-80 overflow-auto') : 'sr-only'}>
                        {table()}
                    </div>
                </>
            )}
        </section>
    );
}

/** A plain figures table: a caption, column headings and rows whose first cell heads the row. */
export function FiguresTable({ caption, columns, rows }: { caption: string; columns: readonly string[]; rows: ReadonlyArray<readonly [string, ...Array<string | number>]> }) {
    return (
        <table className="w-full text-sm">
            <caption className="sr-only">{caption}</caption>
            <thead>
                <tr className="text-left text-xs text-content-muted">
                    {columns.map((c) => (
                        <th key={c} scope="col" className="py-1 pr-default font-medium">
                            {c}
                        </th>
                    ))}
                </tr>
            </thead>
            <tbody>
                {rows.map(([head, ...cells], i) => (
                    <tr key={`${head}-${i}`} className="border-t border-border-subtle">
                        <th scope="row" className="py-1 pr-default text-left font-normal tabular-nums">
                            {head}
                        </th>
                        {cells.map((cell, j) => (
                            <td key={j} className="py-1 pr-default tabular-nums">
                                {cell}
                            </td>
                        ))}
                    </tr>
                ))}
            </tbody>
        </table>
    );
}
