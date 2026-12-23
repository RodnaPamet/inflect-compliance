'use client';

/**
 * The files an outside auditor asks for (Inflect Business P26): the exports of
 * the book, newest first. Asking for one opens it beside the list and
 * prepares its files step by step; one that was interrupted is continued from
 * where it stopped. Nothing here sends anything: a person hands the files
 * over.
 */
import { useCallback, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate } from '@inflect/ui/lib/format-date';
import { exportRowCount, STOCK_EXPORT_STATUS_VARIANT, stockExportStatusKey, type StockExportWire } from '@/lib/erp/costing/check-ui';
import { useMemberName } from '../_shared/use-erp-ui';
import { CreateExportModal } from './CreateExportModal';
import { ExportSheet } from './ExportSheet';
import type { StockCheckViewProps } from './StockCheckClient';
import { useExportBuild } from './use-export-build';
import { useExportPages } from './use-export-pages';

export function ExportsView({ bookId, today, filterDefs, viewSwitch, viewer, seeds }: StockCheckViewProps) {
    const t = useTranslations('modules');
    const toast = useToast();
    const nameOf = useMemberName(t('erp.stockCheck.exports.formerMember'));
    const [creating, setCreating] = useState<{ revisionOf: StockExportWire | null } | null>(null);
    const [openId, setOpenId] = useState<string | null>(null);
    const [builds, setBuilds] = useState(0);
    const list = useExportPages(bookId, seeds.exports);
    const { reread } = list;
    const settled = useCallback(
        (built: { exportStatus: string } | null) => {
            if (built?.exportStatus === 'PREPARED') toast.success(t('erp.stockCheck.exports.ready'));
            setBuilds((n) => n + 1);
            reread();
        },
        [reread, t, toast],
    );
    const build = useExportBuild(settled);
    const running = build.runningId !== null;

    const columns = useMemo(
        () =>
            createColumns<StockExportWire>([
                {
                    id: 'export',
                    header: t('erp.stockCheck.exports.colExport'),
                    cell: ({ row }) => (
                        <span className="flex flex-col">
                            <span className="text-content-emphasis">{row.original.exportCode}</span>
                            <span className="text-xs text-content-muted">{t('erp.stockCheck.exports.revision', { revision: row.original.revision })}</span>
                        </span>
                    ),
                },
                {
                    id: 'period',
                    header: t('erp.stockCheck.exports.period'),
                    cell: ({ row }) => (
                        <span className="flex flex-col">
                            <span className="whitespace-nowrap">{t('erp.stockCheck.dayRange', { from: formatDate(row.original.startsOn), to: formatDate(row.original.endsOn) })}</span>
                            <span className="text-xs text-content-muted">{row.original.warehouses.map((w) => w.code).join(', ')}</span>
                        </span>
                    ),
                },
                {
                    id: 'status',
                    header: t('erp.stockCheck.exports.colStatus'),
                    cell: ({ row }) => (
                        <StatusBadge variant={STOCK_EXPORT_STATUS_VARIANT[row.original.exportStatus] ?? 'neutral'}>
                            {t(`erp.stockCheck.exportStatus.${stockExportStatusKey(row.original.exportStatus)}`)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'people',
                    header: t('erp.stockCheck.exports.colPeople'),
                    cell: ({ row }) => (
                        <span className="flex flex-col">
                            <span>{t('erp.stockCheck.exports.preparedBy', { name: nameOf(row.original.preparedByUserId) ?? '—' })}</span>
                            {row.original.approvedByUserId && (
                                <span className="text-xs text-content-muted">{t('erp.stockCheck.exports.approvedBy', { name: nameOf(row.original.approvedByUserId) ?? '—' })}</span>
                            )}
                        </span>
                    ),
                },
                { id: 'rows', header: t('erp.stockCheck.exports.colRows'), cell: ({ row }) => <span className="tabular-nums">{exportRowCount(row.original)}</span> },
            ]),
        [t, nameOf],
    );

    return (
        <EntityListPage<StockExportWire>
            header={{
                title: t('erp.stockCheck.title'),
                description: t('erp.stockCheck.exports.description'),
                actions:
                    bookId && viewer.manages ? (
                        <Button variant="primary" icon={<Plus />} onClick={() => setCreating({ revisionOf: null })} disabled={running} id="erp-stock-export-new">
                            {t('erp.stockCheck.exports.newExport')}
                        </Button>
                    ) : undefined,
            }}
            kpis={viewSwitch}
            banner={
                list.failed ? (
                    <InlineNotice variant="error" id="erp-stock-exports-notice">
                        {t('erp.stockCheck.loadFailed')}
                    </InlineNotice>
                ) : (
                    <InlineNotice variant="info" id="erp-stock-exports-notice">
                        {running ? t('erp.stockCheck.exports.running', { files: build.files, rows: build.rows }) : t('erp.stockCheck.exports.notSent')}
                    </InlineNotice>
                )
            }
            filters={{ defs: filterDefs }}
            table={{
                data: list.rows,
                columns,
                loading: list.loading,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                onRowClick: (row) => setOpenId(row.original.id),
                'data-testid': 'erp-stock-exports-table',
                resourceName: (plural) => (plural ? t('erp.stockCheck.exports.resourcePlural') : t('erp.stockCheck.exports.resourceSingular')),
                emptyState: bookId ? (
                    <EmptyState icon={BulletList} title={t('erp.stockCheck.exports.emptyTitle')} description={t('erp.stockCheck.exports.emptyDesc')} />
                ) : (
                    <EmptyState icon={BulletList} title={t('erp.stockCheck.noBooks')} description={t('erp.stockCheck.noBooksDesc')} />
                ),
            }}
            tableFooter={
                list.hasMore ? (
                    <div className="flex justify-center pt-default">
                        <Button variant="secondary" onClick={() => void list.showMore()} loading={list.loadingMore} disabled={list.loadingMore} id="erp-stock-exports-more">
                            {t('erp.stockCheck.showMore')}
                        </Button>
                    </div>
                ) : undefined
            }
        >
            {openId && (
                <ExportSheet
                    exportId={openId}
                    viewer={viewer}
                    loaded={list.rows}
                    moreToLoad={list.hasMore}
                    build={build}
                    settled={builds}
                    onOpen={setOpenId}
                    onRevise={(item) => {
                        // One layer at a time: the sheet comes back if the revision is given up.
                        setOpenId(null);
                        setCreating({ revisionOf: item });
                    }}
                    onClose={() => setOpenId(null)}
                    onChanged={reread}
                />
            )}
            {creating && bookId && (
                <CreateExportModal
                    bookId={bookId}
                    today={today}
                    revisionOf={creating.revisionOf}
                    onClose={() => {
                        setOpenId(creating.revisionOf?.id ?? null);
                        setCreating(null);
                    }}
                    onDone={(created) => {
                        setCreating(null);
                        setOpenId(created.id);
                        reread();
                        // The files are prepared at once; the person need not ask for it.
                        if (created.can.build) void build.run(created.id);
                    }}
                />
            )}
        </EntityListPage>
    );
}
