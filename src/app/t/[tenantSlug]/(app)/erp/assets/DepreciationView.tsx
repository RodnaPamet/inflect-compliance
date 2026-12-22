'use client';

/**
 * The monthly depreciation batches of the book, newest month first (Inflect
 * Business P18). One person prepares a batch and another approves it, which
 * posts the accounting part to the ledger; the tax part is kept for the tax
 * return and posted nowhere. A row opens the batch beside the list.
 */
import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { useFilters } from '@/components/ui/filter';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate } from '@inflect/ui/lib/format-date';
import { assetMoney, depreciationPath, depreciationVariant, preparablePeriods, type DepreciationRunRow, type DepreciationRunsWire } from '@/lib/erp/assets/register-ui';
import type { AssetViewProps } from './AssetsClient';
import { BatchSheet } from './BatchSheet';
import { PrepareBatchModal } from './PrepareBatchModal';
import { useAssetPages } from './use-asset-pages';

const rowsOf = (page: DepreciationRunsWire) => page.runs;

export function DepreciationView({ bookId, periods, filterDefs, strip, notice, viewer, seeds, lastPosted, refresh }: AssetViewProps) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const toast = useToast();
    const { state } = useFilters();
    const [preparing, setPreparing] = useState(false);
    const [openRun, setOpenRun] = useState<string | null>(null);
    const periodCode = state.period?.[0];
    const runStatus = state.run?.[0];
    const list = useAssetPages<DepreciationRunRow, DepreciationRunsWire>(bookId ? depreciationPath(bookId, { periodCode, runStatus }) : null, rowsOf, seeds.runs);
    const waiting = list.rows.find((r) => r.runStatus === 'PREPARED');
    const open = preparablePeriods(periods, lastPosted).codes.length > 0;
    const reread = () => {
        list.reread();
        refresh();
    };

    const columns = useMemo(
        () =>
            createColumns<DepreciationRunRow>([
                {
                    id: 'period',
                    header: t('erp.assetRegister.depreciation.month'),
                    accessorFn: (r) => r.periodCode,
                    cell: ({ row }) => (
                        <span className="flex flex-col">
                            <span className="tabular-nums text-content-emphasis">{row.original.periodCode}</span>
                            <span className="text-xs text-content-muted">{t('erp.assetRegister.depreciation.batchNo', { number: row.original.runNo })}</span>
                        </span>
                    ),
                },
                {
                    id: 'book',
                    header: t('erp.assetRegister.depreciation.colBook'),
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{assetMoney(row.original.bookTotalMinor, row.original.currency, locale)}</span>,
                },
                {
                    id: 'tax',
                    header: t('erp.assetRegister.depreciation.colTax'),
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums text-content-muted">{assetMoney(row.original.taxTotalMinor, row.original.currency, locale)}</span>,
                },
                {
                    id: 'status',
                    header: t('erp.assetRegister.colStatus'),
                    accessorFn: (r) => r.runStatus,
                    cell: ({ row }) => <StatusBadge variant={depreciationVariant(row.original.runStatus)}>{t(`erp.assetRegister.runStatus.${row.original.runStatus}`)}</StatusBadge>,
                },
                {
                    id: 'prepared',
                    header: t('erp.assetRegister.depreciation.colPrepared'),
                    accessorFn: (r) => r.createdAt,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.createdAt)}</span>,
                },
            ]),
        [t, locale],
    );

    const empty = !bookId
        ? { title: t('erp.assetRegister.noBooks'), description: t('erp.assetRegister.noBooksDesc') }
        : periodCode || runStatus
          ? { title: t('erp.assetRegister.depreciation.emptyMatchingTitle'), description: t('erp.assetRegister.emptyMatchingDesc') }
          : { title: t('erp.assetRegister.depreciation.noBatches'), description: t('erp.assetRegister.depreciation.noBatchesDesc') };

    return (
        <EntityListPage<DepreciationRunRow>
            header={{
                title: t('erp.assetRegister.title'),
                description: t('erp.assetRegister.depreciation.description'),
                actions:
                    bookId && viewer.manages && open ? (
                        <Button variant="primary" icon={<Plus />} onClick={() => setPreparing(true)} id="erp-depreciation-new">
                            {t('erp.assetRegister.depreciation.newBatch')}
                        </Button>
                    ) : undefined,
            }}
            kpis={strip}
            banner={
                notice ??
                (list.failed ? (
                    <InlineNotice variant="error" id="erp-depreciation-notice">
                        {t('erp.assetRegister.depreciation.loadFailed')}
                    </InlineNotice>
                ) : waiting ? (
                    <InlineNotice variant="info" id="erp-depreciation-notice">
                        {t('erp.assetRegister.depreciation.waits', { period: waiting.periodCode })}
                    </InlineNotice>
                ) : undefined)
            }
            filters={{ defs: filterDefs }}
            table={{
                data: list.rows,
                columns,
                loading: list.loading,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                onRowClick: (row) => setOpenRun(row.original.id),
                'data-testid': 'erp-depreciation-table',
                resourceName: (plural) => (plural ? t('erp.assetRegister.depreciation.resourcePlural') : t('erp.assetRegister.depreciation.resourceSingular')),
                emptyState: <EmptyState icon={BulletList} title={empty.title} description={empty.description} />,
            }}
            tableFooter={
                list.hasMore ? (
                    <div className="flex justify-center pt-default">
                        <Button variant="secondary" onClick={() => void list.showMore()} loading={list.loadingMore} disabled={list.loadingMore} id="erp-depreciation-more">
                            {t('erp.assetRegister.showMore')}
                        </Button>
                    </div>
                ) : undefined
            }
        >
            {preparing && bookId && (
                <PrepareBatchModal
                    bookId={bookId}
                    periods={periods}
                    lastPosted={lastPosted}
                    onClose={() => setPreparing(false)}
                    onDone={(runId) => {
                        setPreparing(false);
                        toast.success(t('erp.assetRegister.depreciation.prepared'));
                        reread();
                        setOpenRun(runId);
                    }}
                />
            )}
            {openRun && bookId && <BatchSheet bookId={bookId} runId={openRun} viewer={viewer} onClose={() => setOpenRun(null)} onChanged={reread} />}
        </EntityListPage>
    );
}
