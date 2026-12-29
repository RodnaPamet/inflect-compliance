'use client';

/**
 * What each warehouse holds (Inflect Business P25.2c): a row per item and
 * warehouse, on hand, reserved, available, on the way and in quarantine, in
 * the item's base unit. A frozen warehouse's figures are labelled with when
 * they were last confirmed. A warehouse another system keeps has no row: it
 * is named above the list, so its silence never reads as "none in stock". A
 * row opens the item's sheet.
 */
import { useMemo } from 'react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { BoxArchive } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import type { OverviewRow, OverviewWire } from '../_shared/stock-types';
import { useErpT } from '../_shared/use-erp-ui';
import { ItemStockSheet } from './ItemStockSheet';
import { useInventoryList } from './use-inventory-list';
import type { InventoryViewProps } from './view-props';

const FIGURES = ['onHand', 'reserved', 'available', 'inTransit', 'quarantined'] as const;

export function StockView({ defs, sections, initial, open, onOpen }: InventoryViewProps) {
    const t = useErpT();
    const { list, path, filtered } = useInventoryList<OverviewRow>('stock', initial);
    // The same read as the list's first page: which warehouses it leaves out.
    const first = useTenantSWR<OverviewWire>(path, { fallbackData: path === initial.path ? (initial.page as unknown as OverviewWire) : undefined });
    const external = first.data?.external ?? [];

    const columns = useMemo(
        () =>
            createColumns<OverviewRow>([
                {
                    id: 'item',
                    header: t('erp.inventory.item'),
                    accessorFn: (r) => r.sku,
                    cell: ({ row }) => (
                        <div className="min-w-0">
                            <span className="font-mono text-content-emphasis">{row.original.sku}</span>
                            <p className="line-clamp-1 text-xs text-content-muted">{row.original.itemLabel}</p>
                        </div>
                    ),
                },
                {
                    id: 'warehouse',
                    header: t('erp.inventory.warehouse'),
                    accessorFn: (r) => r.warehouseCode,
                    cell: ({ row }) => (
                        <div className="space-y-tight">
                            <span>{row.original.warehouseCode}</span>
                            {row.original.label === 'FROZEN' && (
                                <div>
                                    <StatusBadge variant="warning" size="sm">
                                        {row.original.confirmedAt
                                            ? t('erp.inventory.frozenConfirmed', { at: formatDateTime(row.original.confirmedAt) })
                                            : t('erp.inventory.warehouseStatus.FROZEN')}
                                    </StatusBadge>
                                </div>
                            )}
                        </div>
                    ),
                },
                ...FIGURES.map((figure) => ({
                    id: figure,
                    header: t(`erp.inventory.figure.${figure}`),
                    accessorFn: (r: OverviewRow) => r[figure],
                    cell: ({ row }: { row: { original: OverviewRow } }) => (
                        <span className={figure === 'available' ? 'whitespace-nowrap tabular-nums text-content-emphasis' : 'whitespace-nowrap tabular-nums text-content-muted'}>
                            {t('erp.inventory.amount', { quantity: row.original[figure], unit: row.original.unitCode })}
                        </span>
                    ),
                })),
            ]),
        [t],
    );

    return (
        <EntityListPage<OverviewRow>
            header={{ title: t('erp.inventory.title'), description: t('erp.inventory.stockDesc') }}
            kpis={sections}
            filters={{ defs, searchId: 'erp-inventory-search', searchPlaceholder: t('erp.inventory.searchItems') }}
            banner={
                list.failed ? (
                    <InlineNotice variant="error" id="erp-inventory-error">{t('erp.inventory.loadFailed')}</InlineNotice>
                ) : external.length > 0 ? (
                    <InlineNotice variant="info" id="erp-inventory-external" title={t('erp.inventory.externalTitle')}>
                        <ul className="space-y-tight">
                            {external.map((w) => (
                                <li key={w.warehouseId}>
                                    {w.externalSystem
                                        ? t('erp.inventory.externalNamed', { warehouse: `${w.warehouseCode} · ${w.warehouseLabel}`, system: w.externalSystem })
                                        : t('erp.inventory.externalUnnamed', { warehouse: `${w.warehouseCode} · ${w.warehouseLabel}` })}
                                </li>
                            ))}
                        </ul>
                    </InlineNotice>
                ) : undefined
            }
            table={{
                data: list.rows,
                columns,
                loading: list.loading,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                onRowClick: (row) => onOpen(row.original.itemId),
                'data-testid': 'erp-inventory-stock-table',
                resourceName: (plural) => t(plural ? 'erp.inventory.stockRows' : 'erp.inventory.stockRow'),
                emptyState: (
                    <EmptyState
                        icon={BoxArchive}
                        title={t(filtered ? 'erp.inventory.noMatches' : 'erp.inventory.noStock')}
                        description={t(filtered ? 'erp.inventory.noMatchesDesc' : 'erp.inventory.noStockDesc')}
                    />
                ),
            }}
            tableFooter={<LoadMoreFooter list={list} id="erp-inventory-stock-more" />}
        >
            {open && <ItemStockSheet key={open} itemId={open} onClose={() => onOpen(null)} />}
        </EntityListPage>
    );
}
