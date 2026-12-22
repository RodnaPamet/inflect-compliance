'use client';

/**
 * Every asset of the book, newest first (Inflect Business P18), with what it
 * cost, what has been written off and what it is carried at. A row opens the
 * asset's own page. "Asset" drafts a new one; a second person approves it
 * before it is in the books.
 */
import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate } from '@inflect/ui/lib/format-date';
import {
    assetHref,
    assetListPath,
    assetMoney,
    assetNumberText,
    assetStatusVariant,
    currentAssetPeriod,
    type AssetRow,
    type AssetsWire,
} from '@/lib/erp/assets/register-ui';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantContext } from '@/lib/tenant-context-provider';
import type { AssetViewProps } from './AssetsClient';
import { ExportLink } from './ExportLink';
import { NewAssetModal } from './NewAssetModal';
import { useAssetPages } from './use-asset-pages';

const rowsOf = (page: AssetsWire) => page.assets;

export function RegisterView({ bookId, periods, today, filterDefs, strip, notice, classes, viewer, seeds }: AssetViewProps) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const { tenantSlug } = useTenantContext();
    const push = useGuardedPush();
    const { state, search } = useFilters();
    const [adding, setAdding] = useState(false);
    const status = state.status?.[0];
    const classId = state.class?.[0];
    const list = useAssetPages<AssetRow, AssetsWire>(bookId ? assetListPath(bookId, { status, classId, search }) : null, rowsOf, seeds.assets);
    const usable = useMemo(() => (classes ?? []).filter((c) => c.classStatus === 'ACTIVE'), [classes]);
    const exportPeriod = currentAssetPeriod(periods, today);

    const columns = useMemo(
        () =>
            createColumns<AssetRow>([
                {
                    id: 'asset',
                    header: t('erp.assetRegister.register.colAsset'),
                    accessorFn: (r) => r.assetNumber,
                    cell: ({ row }) => (
                        <span className="flex flex-col">
                            <span className="text-content-emphasis">{row.original.label}</span>
                            <span className="font-mono text-xs text-content-muted">{assetNumberText(row.original.assetNumber)}</span>
                        </span>
                    ),
                },
                {
                    id: 'class',
                    header: t('erp.assetRegister.register.colClass'),
                    accessorFn: (r) => r.assetClass.code,
                    cell: ({ row }) => <span className="text-content-muted">{row.original.assetClass.label}</span>,
                },
                {
                    id: 'inService',
                    header: t('erp.assetRegister.register.colInService'),
                    accessorFn: (r) => r.inServiceOn,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.inServiceOn)}</span>,
                },
                {
                    id: 'cost',
                    header: t('erp.assetRegister.register.colCost'),
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{assetMoney(row.original.costMinor, row.original.currency, locale)}</span>,
                },
                {
                    id: 'writtenOff',
                    header: t('erp.assetRegister.register.colWrittenOff'),
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{assetMoney(row.original.writtenOffMinor, row.original.currency, locale)}</span>,
                },
                {
                    id: 'carrying',
                    header: t('erp.assetRegister.register.colCarrying'),
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap tabular-nums text-content-emphasis">{assetMoney(row.original.carryingMinor, row.original.currency, locale)}</span>
                    ),
                },
                {
                    id: 'status',
                    header: t('erp.assetRegister.colStatus'),
                    accessorFn: (r) => r.assetStatus,
                    cell: ({ row }) => <StatusBadge variant={assetStatusVariant(row.original.assetStatus)}>{t(`erp.assetRegister.status.${row.original.assetStatus}`)}</StatusBadge>,
                },
            ]),
        [t, locale],
    );

    const narrowed = Boolean(status || classId || search.trim());
    const empty = !bookId
        ? { title: t('erp.assetRegister.noBooks'), description: t('erp.assetRegister.noBooksDesc') }
        : narrowed
          ? { title: t('erp.assetRegister.register.emptyMatchingTitle'), description: t('erp.assetRegister.emptyMatchingDesc') }
          : { title: t('erp.assetRegister.register.noAssets'), description: t('erp.assetRegister.register.noAssetsDesc') };
    // Without a class there is no account to draft an asset to.
    const needsClass = viewer.manages && classes !== null && usable.length === 0;

    return (
        <EntityListPage<AssetRow>
            header={{
                title: t('erp.assetRegister.title'),
                description: t('erp.assetRegister.description'),
                actions:
                    bookId && viewer.manages && usable.length > 0 ? (
                        <Button variant="primary" icon={<Plus />} onClick={() => setAdding(true)} id="erp-assets-new">
                            {t('erp.assetRegister.newAsset')}
                        </Button>
                    ) : undefined,
            }}
            kpis={strip}
            banner={
                notice ??
                (list.failed ? (
                    <InlineNotice variant="error" id="erp-assets-register-notice">
                        {t('erp.assetRegister.loadFailed')}
                    </InlineNotice>
                ) : needsClass && bookId ? (
                    <InlineNotice variant="info" id="erp-assets-needs-class">
                        {t('erp.assetRegister.register.needsClass')}
                    </InlineNotice>
                ) : undefined)
            }
            filters={{
                defs: filterDefs,
                searchId: 'erp-assets-search',
                searchPlaceholder: t('erp.assetRegister.searchPlaceholder'),
                toolbarActions: bookId && exportPeriod ? <ExportLink bookId={bookId} periodCode={exportPeriod} /> : undefined,
            }}
            table={{
                data: list.rows,
                columns,
                loading: list.loading,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                onRowClick: (row) => push(assetHref(tenantSlug, row.original.bookId, row.original.id)),
                'data-testid': 'erp-assets-table',
                resourceName: (plural) => (plural ? t('erp.assetRegister.register.resourcePlural') : t('erp.assetRegister.register.resourceSingular')),
                emptyState: <EmptyState icon={BulletList} title={empty.title} description={empty.description} />,
            }}
            tableFooter={
                list.hasMore ? (
                    <div className="flex justify-center pt-default">
                        <Button variant="secondary" onClick={() => void list.showMore()} loading={list.loadingMore} disabled={list.loadingMore} id="erp-assets-more">
                            {t('erp.assetRegister.showMore')}
                        </Button>
                    </div>
                ) : undefined
            }
        >
            {adding && bookId && (
                <NewAssetModal
                    bookId={bookId}
                    classes={usable}
                    periods={periods}
                    onClose={() => setAdding(false)}
                    onDone={(assetId) => push(assetHref(tenantSlug, bookId, assetId))}
                />
            )}
        </EntityListPage>
    );
}
