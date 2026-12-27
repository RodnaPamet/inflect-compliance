'use client';

/**
 * What was wrong with the file (Infleqt Audit 6b): the kinds of mistake with
 * their counts first, because one wrong choice usually explains them all, then
 * row by row. The cells are the client's own text.
 */
import { useMemo } from 'react';
import { Download } from 'lucide-react';

import { buttonVariants } from '@/components/ui/button-variants';
import { InlineNotice } from '@/components/ui/inline-notice';
import { DataTable, createColumns } from '@/components/ui/table';
import { Heading } from '@/components/ui/typography';
import type { DatasetRefusalView, DatasetRefusalsView } from '@/app-layer/usecases/audit-dataset-import';
import type { DatasetDetailView } from '@/app-layer/usecases/audit-datasets';
import { cn } from '@inflect/ui/lib/cn';

import { MoreRows } from '../_components/MoreRows';
import { datasetPath, useDatasetWords } from '../_components/dataset-ui';
import { usePages } from '../_components/use-pages';

const TEXTS_SHOWN = 8;
type NumberedRefusal = DatasetRefusalView & { place: number };

export function RefusedRows({ tenantSlug, dataset }: { tenantSlug: string; dataset: DatasetDetailView }) {
    const words = useDatasetWords();
    const { t, number } = words;
    const list = usePages<DatasetRefusalsView>(`${datasetPath(dataset.id)}/refusals`);
    const first = list.pages[0];
    const pages = list.pages;
    const rows = useMemo<NumberedRefusal[]>(() => pages.flatMap(({ refusals }) => refusals).map((refusal, place) => ({ ...refusal, place })), [pages]);

    const columns = useMemo(() => {
        const where = ({ header, columnNo }: DatasetRefusalView) => header || (columnNo === null ? t('detail.groupWhole') : t('new.columnNo', { number: columnNo }));
        return createColumns<NumberedRefusal>([
            { id: 'line', header: t('refusals.line'), accessorFn: (r) => r.lineNo, cell: ({ row }) => <span className="tabular-nums text-content-muted">{number(row.original.lineNo)}</span> },
            { id: 'column', header: t('refusals.column'), accessorFn: where, cell: ({ getValue }) => <span className="wrap-anywhere text-content-default">{getValue() as string}</span> },
            { id: 'problem', header: t('refusals.problem'), accessorFn: (r) => t(`refusals.codes.${r.code}`), cell: ({ getValue }) => <span className="text-content-default">{getValue() as string}</span> },
            {
                id: 'value',
                header: t('refusals.value'),
                accessorFn: (r) => r.cellText ?? '',
                cell: ({ row: { original: r } }) =>
                    r.cellText ? (
                        <span className="wrap-anywhere text-content-default">{r.cellText}</span>
                    ) : (
                        // A row refused as a whole is not empty: none of its cells is quoted.
                        <span className="text-content-subtle">{r.code === 'VALUE_MISSING' ? t('detail.emptyCell') : '—'}</span>
                    ),
            },
        ]);
    }, [t, number]);

    return (
        <>
            {first && (
                <section className="space-y-default" aria-labelledby="client-data-wrong" id="client-data-groups">
                    <Heading level={3} as="h2" id="client-data-wrong">
                        {t('detail.whatIsWrong')}
                    </Heading>
                    <ul className="divide-y divide-border-subtle rounded-lg border border-border-subtle">
                        {first.groups.map(({ code, columnNo, header, count }) => {
                            const texts = first.texts.find((found) => found.code === code)?.values;
                            return (
                                <li key={`${code}:${columnNo}`} className="flex flex-wrap items-start justify-between gap-tight px-4 py-3">
                                    <div className="min-w-0 flex-1 max-md:basis-full">
                                        <p className="text-sm font-medium text-content-emphasis">{t(`refusals.codes.${code}`)}</p>
                                        <p className="text-sm text-content-muted wrap-anywhere">
                                            {columnNo === null ? t('detail.groupWhole') : t('detail.groupWhere', { column: header || t('new.columnNo', { number: columnNo }) })}
                                        </p>
                                        {texts && texts.length > 0 && (
                                            <p className="text-sm text-content-muted wrap-anywhere">
                                                {t('detail.groupValues', { values: texts.slice(0, TEXTS_SHOWN).map(({ text }) => text).join(' · ') })}
                                            </p>
                                        )}
                                    </div>
                                    <p className="text-sm tabular-nums text-content-muted">{t('detail.groupCount', { count })}</p>
                                </li>
                            );
                        })}
                    </ul>
                </section>
            )}
            <section className="space-y-default" aria-labelledby="client-data-refused-heading">
                <div className="flex flex-wrap items-center justify-between gap-tight">
                    <Heading level={3} as="h2" id="client-data-refused-heading">
                        {t('detail.refusedList')}
                    </Heading>
                    <a
                        href={`/api/t/${encodeURIComponent(tenantSlug)}${datasetPath(dataset.id)}/refusals/export`}
                        className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), 'gap-tight')}
                        id="client-data-refusals-download"
                        download
                    >
                        <Download className="size-4 shrink-0" aria-hidden="true" />
                        {t('detail.download')}
                    </a>
                </div>
                {first?.cut && (
                    <InlineNotice variant="info" id="client-data-refusals-cut">
                        {t('detail.listed', { listed: first.listedRows, refused: first.refusedRows })}
                    </InlineNotice>
                )}
                <DataTable
                    data={rows}
                    columns={columns}
                    getRowId={(r) => String(r.place)}
                    selectionEnabled={false}
                    loading={list.loading}
                    error={list.error ? t('loadFailed') : undefined}
                    emptyState={t('detail.noRefusals')}
                    resourceName={(plural) => (plural ? t('detail.rowsPlural') : t('detail.rowsSingular'))}
                    data-testid="client-data-refusals"
                />
                <MoreRows id="client-data-refusals-more" hasMore={list.hasMore} loading={list.loadingMore} failed={list.moreFailed} onMore={() => void list.more()} />
            </section>
        </>
    );
}
