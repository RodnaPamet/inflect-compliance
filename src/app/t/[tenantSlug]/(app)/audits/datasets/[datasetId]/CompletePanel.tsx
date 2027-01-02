'use client';

/**
 * What was imported (Infleqt Audit 6b): the totals, what is worth knowing about
 * them, which columns the file had, where it came from and its rows. A figure
 * the file gives nothing for says so; it is never shown as zero.
 */
import { useMemo } from 'react';

import { InlineNotice } from '@/components/ui/inline-notice';
import { KPIStat } from '@/components/ui/metric';
import { Skeleton } from '@/components/ui/skeleton';
import { DataTable, createColumns } from '@/components/ui/table';
import { Heading } from '@/components/ui/typography';
import type { DatasetDetailView, DatasetLinesView } from '@/app-layer/usecases/audit-datasets';
import { DATASET_KIND_SPECS, isDatasetKind, type DatasetColumn } from '@/lib/audit-datasets/kinds';
import { warningSaid, warningsToSay } from '@/lib/audit-datasets/warning-words';

import { MoreRows } from '../_components/MoreRows';
import { RequestReopenedNotice } from '../_components/RequestReopenedNotice';
import { useDatasetCell } from '../_components/dataset-cell';
import { datasetPath, useDatasetWords } from '../_components/dataset-ui';
import { usePages } from '../_components/use-pages';
import { DatasetFacts } from './DatasetFacts';
import { RowsRemoved, SummaryState } from './SummaryState';

type Line = DatasetLinesView['lines'][number];

const counts = (cells: unknown): Record<string, number> => (typeof cells === 'object' && cells !== null ? (cells as Record<string, number>) : {});

export function CompletePanel({ tenantSlug, dataset: d, onChanged }: { tenantSlug: string; dataset: DatasetDetailView; onChanged: () => Promise<unknown> }) {
    const words = useDatasetWords();
    const { t, number, decimal, money, field } = words;
    const cellText = useDatasetCell();
    const spec = isDatasetKind(d.datasetKind) ? DATASET_KIND_SPECS[d.datasetKind] : null;
    const { pages, error, loading, hasMore, more, loadingMore, moreFailed } = usePages<DatasetLinesView>(d.linesRemovedAt ? null : `${datasetPath(d.id)}/rows`);
    const lines = useMemo(() => pages.flatMap((page) => page.lines), [pages]);
    const shown = pages[0]?.columns;

    const columns = useMemo(
        () =>
            createColumns<Line>([
                { id: 'line', header: t('new.sampleRow'), accessorFn: ({ lineNo }) => lineNo, cell: ({ row }) => <span className="tabular-nums text-content-subtle">{number(row.original.lineNo)}</span> },
                ...(shown ?? []).map((column, i) => ({
                    id: column,
                    header: field(column, d.datasetKind),
                    accessorFn: ({ values }: Line) => cellText(column as DatasetColumn, values[i] ?? null),
                    cell: ({ getValue }: { getValue: () => unknown }) => <span className="wrap-anywhere text-content-default">{(getValue() as string) || '—'}</span>,
                })),
            ]),
        [shown, t, number, field, cellText, d.datasetKind],
    );

    const notInFile = <span className="text-base text-content-muted">{t('detail.notInFile')}</span>;
    const totals: { label: string; value: React.ReactNode }[] = [
        { label: t('detail.rows'), value: number(d.rowsTotal) },
        ...(spec?.columns.includes('quantity') ? [{ label: t('detail.quantity'), value: d.totals.quantity === null ? notInFile : decimal(d.totals.quantity) }] : []),
        ...(spec?.value ? [{ label: d.datasetKind === 'SALES_LINES' ? t('detail.valueSales') : t('detail.valueCost'), value: d.totals.value === null ? notInFile : money(d.totals.value, d.currency) }] : []),
        ...(spec?.costValue ? [{ label: t('detail.costOfSales'), value: d.totals.costValue === null ? notInFile : money(d.totals.costValue, d.currency) }] : []),
    ];
    const about = [
        ...(d.valueDerivedRows + d.costDerivedRows > 0 ? [t('detail.derived', { count: d.valueDerivedRows + d.costDerivedRows })] : []),
        ...(d.totals.value !== null && d.valueMissingRows > 0 ? [t('detail.missing', { count: d.valueMissingRows })] : []),
        ...(d.totals.costValue !== null && d.costMissingRows > 0 ? [t('detail.costMissing', { count: d.costMissingRows })] : []),
    ];
    const leftOut = (
        [
            ['detail.leftOutAbove', d.leftOutAbove],
            ['detail.leftOutBelow', d.leftOutBelow],
            ['detail.leftOutPeriod', d.leftOutOfPeriod],
        ] as const
    ).filter(([, count]) => count > 0);
    const warnings = warningsToSay(d);
    const blank = counts(d.blankCells);
    const absent = spec?.columns.filter((column) => !d.presentColumns.includes(column)) ?? [];

    return (
        <>
            {d.requestReopened && <RequestReopenedNotice tenantSlug={tenantSlug} reopened={d.requestReopened} mayImport={d.can.import} />}
            {d.linesRemovedAt && <RowsRemoved dataset={d} />}
            {warnings.length > 0 && (
                <InlineNotice variant="warning" title={t('detail.warnings')} id="client-data-warnings">
                    <ul className="list-disc space-y-tight pl-5">
                        {warnings.map((warning) => (
                            <li key={warning}>{warningSaid(warning, { t, field: (of) => field(of, d.datasetKind) })}</li>
                        ))}
                    </ul>
                </InlineNotice>
            )}
            <section className="space-y-default" aria-labelledby="client-data-totals">
                <Heading level={3} as="h2" id="client-data-totals">
                    {t('detail.totals')}
                </Heading>
                <div className="grid grid-cols-1 gap-default sm:grid-cols-2 lg:grid-cols-4">
                    {totals.map(({ label, value }) => (
                        <div key={label} className="min-w-0 rounded-lg border border-border-subtle p-4 wrap-anywhere">
                            <KPIStat size="sm" label={label} value={value} />
                        </div>
                    ))}
                </div>
                {about.map((sentence) => (
                    <p key={sentence} className="text-sm text-content-muted">
                        {sentence}
                    </p>
                ))}
                {leftOut.length > 0 && (
                    <div className="text-sm text-content-muted" id="client-data-left-out">
                        <p>
                            {t('detail.leftOut')}. {t('detail.fileRows', { count: d.fileRows })}
                        </p>
                        <ul className="list-disc pl-5">
                            {leftOut.map(([key, count]) => (
                                <li key={key}>{t(key, { count })}</li>
                            ))}
                        </ul>
                    </div>
                )}
                <SummaryState dataset={d} onAsked={onChanged} />
            </section>
            <section className="space-y-default" aria-labelledby="client-data-columns-heading">
                <Heading level={3} as="h2" id="client-data-columns-heading">
                    {t('detail.columns')}
                </Heading>
                <dl className="grid grid-cols-1 gap-default text-sm sm:grid-cols-2">
                    <div>
                        <dt className="text-xs text-content-muted">{t('detail.columnsPresent')}</dt>
                        <dd className="text-content-default">
                            {d.presentColumns.map((column) => (blank[column] ? t('detail.columnBlank', { field: field(column, d.datasetKind), count: blank[column] }) : field(column, d.datasetKind))).join(', ')}
                        </dd>
                    </div>
                    {absent.length > 0 && (
                        <div>
                            <dt className="text-xs text-content-muted">{t('detail.columnsAbsent')}</dt>
                            <dd className="text-content-default">{absent.map((column) => field(column, d.datasetKind)).join(', ')}</dd>
                        </div>
                    )}
                </dl>
            </section>
            <DatasetFacts tenantSlug={tenantSlug} dataset={d} />
            {/* Last: on a phone each row is a card, and there are many. */}
            <section className="space-y-default" aria-labelledby="client-data-rows-heading" hidden={Boolean(d.linesRemovedAt)}>
                <div>
                    <Heading level={3} as="h2" id="client-data-rows-heading">
                        {t('detail.firstRows')}
                    </Heading>
                    <p className="text-sm text-content-muted">{t('detail.firstRowsHint')}</p>
                </div>
                {/* Which columns there are comes with the rows. */}
                {loading ? (
                    <Skeleton className="h-64" />
                ) : (
                    <DataTable
                        data={lines}
                        columns={columns}
                        getRowId={({ lineNo }) => String(lineNo)}
                        selectionEnabled={false}
                        error={error ? t('loadFailed') : undefined}
                        resourceName={(plural) => (plural ? t('detail.rowsPlural') : t('detail.rowsSingular'))}
                        data-testid="client-data-rows"
                    />
                )}
                <MoreRows id="client-data-rows-more" hasMore={hasMore} loading={loadingMore} failed={moreFailed} onMore={() => void more()} />
            </section>
        </>
    );
}
