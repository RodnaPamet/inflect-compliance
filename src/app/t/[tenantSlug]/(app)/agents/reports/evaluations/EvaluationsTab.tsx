'use client';

/**
 * THE EVALUATIONS TAB on `/agents/reports` (Ragas Phase 3.3): what each
 * committed Ragas run measured of this deployment's search and answers, and
 * how a figure moved between runs.
 *
 * READ-ONLY, and offered to the platform operator's workspaces only
 * (`getRagEvaluationHistory` decides). The figures come from the records the
 * build carries; opening the page calls no judge.
 *
 * A figure's readings are always a list. The line above it is drawn only when
 * the server sent a trend, which it does from three runs measured alike: with
 * one or two there is nothing to draw, and the tab says so rather than drawing
 * a line between two points. No record at all is an alert, never an empty state.
 */
import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';

import { Card } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { TrendCard } from '@/components/ui/TrendCard';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import type { RagFigureReading, RagFigureView, RagHistoryRun, RagHistoryView } from '@/lib/ai/evals/rag-history-view';

/** The start of the revision's id: enough to tell two runs of one day apart. */
const shortId = (run: RagHistoryRun) => run.revisionId.slice(0, 8);

/** A number the reader's language writes, with exactly this many decimals. */
const decimals = (locale: string, digits: number) =>
    new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });

function RunRow({ run, newest }: { run: RagHistoryRun; newest: boolean }) {
    const t = useTranslations('agents');
    const locale = useLocale();
    return (
        <li className="space-y-tight" data-testid={`evaluations-run-${run.file}`}>
            <div className="flex flex-wrap items-center gap-compact">
                <span className="text-sm font-medium text-content-emphasis">{formatDateTime(run.ranAt)}</span>
                <span className="font-mono text-xs text-content-muted">{shortId(run)}</span>
                {newest && (
                    <StatusBadge variant="info" size="sm">
                        {t('reports.evaluations.newest')}
                    </StatusBadge>
                )}
                {run.status === 'BUDGET_EXHAUSTED' ? (
                    <StatusBadge variant="warning" size="sm">
                        {t('reports.evaluations.stoppedByBudget')}
                    </StatusBadge>
                ) : (
                    !run.comparable && (
                        <StatusBadge variant="neutral" size="sm">
                            {t('reports.evaluations.notComparable')}
                        </StatusBadge>
                    )
                )}
            </div>
            <p className="text-xs text-content-muted break-words">
                {t('reports.evaluations.runRetriever', {
                    embedding: run.embeddingModel,
                    reranker: run.rerankModel ?? t('reports.evaluations.noReranker'),
                    chunker: run.chunker,
                })}
            </p>
            <p className="text-xs text-content-muted break-words">
                {t('reports.evaluations.runMeasured', {
                    cases: run.cases,
                    answers: run.answerModel,
                    judge: run.judgeModel,
                    spend: decimals(locale, 2).format(run.spendUsd),
                })}
            </p>
        </li>
    );
}

function FigureCard({ figure, runs }: { figure: RagFigureView; runs: ReadonlyMap<string, RagHistoryRun> }) {
    const t = useTranslations('agents');
    const locale = useLocale();
    const format = useMemo(() => {
        const numbers = decimals(locale, figure.unit === 'ms' ? 1 : 3);
        return (value: number) =>
            figure.unit === 'ms' ? t('reports.evaluations.milliseconds', { value: numbers.format(value) }) : numbers.format(value);
    }, [figure.unit, locale, t]);
    const trend = figure.trend;

    const badge = (reading: RagFigureReading) => {
        if (figure.floor === null || reading.value === null) return null;
        return (
            <StatusBadge variant={reading.meets ? 'success' : 'error'} size="sm">
                {t(reading.meets ? 'reports.evaluations.met' : 'reports.evaluations.missed')}
            </StatusBadge>
        );
    };

    return (
        <Card as="section" density="compact" className="space-y-compact" data-testid={`evaluations-figure-${figure.id}`}>
            <Heading level={3}>{t(`reports.evaluations.figure.${figure.id}.name`)}</Heading>
            <p className="text-xs text-content-muted">{t(`reports.evaluations.figure.${figure.id}.what`)}</p>
            <p className="text-xs text-content-default" data-testid={`evaluations-floor-${figure.id}`}>
                {t(`reports.evaluations.better.${figure.better}`)}{' '}
                {figure.floor === null
                    ? t('reports.evaluations.floorUnset')
                    : t(`reports.evaluations.floor.${figure.floor.direction}`, { bound: format(figure.floor.bound) })}
            </p>
            {trend !== null && (
                <TrendCard
                    label={t('reports.evaluations.trendLabel', {
                        figure: t(`reports.evaluations.figure.${figure.id}.name`),
                        count: trend.length,
                    })}
                    value={Number(trend[trend.length - 1].value.toFixed(3))}
                    format={figure.unit === 'ms' ? t('reports.evaluations.milliseconds', { value: '' }) : undefined}
                    points={trend.map((p) => ({ date: new Date(p.ranAt), value: Number(p.value.toFixed(3)) }))}
                    colorClassName="text-content-info"
                />
            )}
            <ul className="space-y-tight" data-testid={`evaluations-readings-${figure.id}`}>
                {figure.readings.map((reading) => {
                    const run = runs.get(reading.file);
                    if (!run) return null;
                    return (
                        <li key={reading.file} className="flex flex-wrap items-baseline justify-between gap-compact text-xs">
                            <span className="text-content-muted">
                                {formatDateTime(run.ranAt)} <span className="font-mono">{shortId(run)}</span>
                            </span>
                            <span className="flex flex-wrap items-center gap-compact">
                                {reading.value === null ? (
                                    <span className="text-content-warning">
                                        {run.status === 'BUDGET_EXHAUSTED'
                                            ? t('reports.evaluations.stoppedByBudget')
                                            : reading.of === 0
                                              ? t('reports.evaluations.notMeasured')
                                              : t('reports.evaluations.notEnough', { covered: reading.covered, of: reading.of })}
                                    </span>
                                ) : (
                                    <>
                                        <span className="text-sm font-semibold text-content-emphasis tabular-nums">{format(reading.value)}</span>
                                        <span className="text-content-muted">
                                            {t('reports.evaluations.covered', { covered: reading.covered, of: reading.of })}
                                        </span>
                                    </>
                                )}
                                {badge(reading)}
                            </span>
                        </li>
                    );
                })}
            </ul>
        </Card>
    );
}

export function EvaluationsTab({ view }: { view: RagHistoryView }) {
    const t = useTranslations('agents');
    const runs = useMemo(() => new Map(view.runs.map((r) => [r.file, r])), [view.runs]);

    return (
        <div className="space-y-section" data-testid="reports-evaluations">
            <Card as="section" className="space-y-default">
                <Heading level={2}>{t('reports.evaluations.heading')}</Heading>
                <p className="text-sm text-content-muted">{t('reports.evaluations.scope')}</p>
                {view.runs.length === 0 && (
                    <InlineNotice variant="error" title={t('reports.evaluations.noneTitle')} data-testid="evaluations-none">
                        {t('reports.evaluations.noneBody')}
                    </InlineNotice>
                )}
                {view.unreadable.length > 0 && (
                    <InlineNotice
                        variant="error"
                        title={t('reports.evaluations.unreadableTitle', { count: view.unreadable.length })}
                        data-testid="evaluations-unreadable"
                    >
                        <ul className="space-y-tight">
                            {view.unreadable.map((u) => (
                                <li key={u.file} className="font-mono text-xs break-all">
                                    {u.file}: {u.reason}
                                </li>
                            ))}
                        </ul>
                    </InlineNotice>
                )}
                {view.runs.length > 0 && (
                    <>
                        <p className="text-sm text-content-muted" data-testid="evaluations-trend-rule">
                            {t('reports.evaluations.trendRule', {
                                comparable: view.runs.filter((r) => r.comparable).length,
                                shown: view.runs.length,
                                min: view.minTrendRuns,
                            })}
                        </p>
                        <ul className="space-y-default" data-testid="evaluations-runs">
                            {view.runs.map((run, i) => (
                                <RunRow key={run.file} run={run} newest={i === 0} />
                            ))}
                        </ul>
                        {view.olderRuns > 0 && (
                            <p className="text-sm text-content-muted" data-testid="evaluations-older">
                                {t('reports.evaluations.older', { count: view.olderRuns })}
                            </p>
                        )}
                    </>
                )}
                {view.moduleRuns > 0 && (
                    <p className="text-sm text-content-muted" data-testid="evaluations-module-runs">
                        {t('reports.evaluations.moduleRuns', { count: view.moduleRuns })}
                    </p>
                )}
            </Card>

            {view.runs.length > 0 && (
                <div className="grid grid-cols-1 gap-default md:grid-cols-2 xl:grid-cols-3">
                    {view.figures.map((figure) => (
                        <FigureCard key={figure.id} figure={figure} runs={runs} />
                    ))}
                </div>
            )}
        </div>
    );
}
