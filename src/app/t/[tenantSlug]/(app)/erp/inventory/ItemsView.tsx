'use client';

/** The workspace's items and how each one's stock is counted (Inflect Business P25.2c). An item itself is added in the accounting records. */
import { useMemo } from 'react';
import { Tag } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import type { ItemRow } from '../_shared/stock-types';
import { useErpT } from '../_shared/use-erp-ui';
import { ItemSheet } from './ItemSheet';
import { useInventoryList } from './use-inventory-list';
import type { InventoryViewProps } from './view-props';

export function ItemsView({ access, defs, sections, initial, open, onOpen }: InventoryViewProps) {
    const t = useErpT();
    const { list, filtered } = useInventoryList<ItemRow>('items', initial);
    const columns = useMemo(
        () =>
            createColumns<ItemRow>([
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
                    id: 'tracking',
                    header: t('erp.inventory.tracking'),
                    accessorFn: (r) => r.stockRule.tracking,
                    cell: ({ row }) => (
                        <span>
                            {t(`erp.inventory.trackingKind.${row.original.stockRule.tracking}`)}
                            {row.original.stockRule.expiryTracked && <span className="text-content-muted"> · {t('erp.inventory.withExpiry')}</span>}
                        </span>
                    ),
                },
                { id: 'unit', header: t('erp.inventory.baseUnit'), accessorFn: (r) => r.unit.unitCode },
                {
                    id: 'status',
                    header: t('erp.inventory.status'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={row.original.status === 'ACTIVE' ? 'success' : 'neutral'}>{t(`erp.inventory.itemStatus.${row.original.status}`)}</StatusBadge>
                    ),
                },
            ]),
        [t],
    );
    return (
        <EntityListPage<ItemRow>
            header={{ title: t('erp.inventory.title'), description: t('erp.inventory.itemsDesc') }}
            kpis={sections}
            filters={{ defs, searchId: 'erp-inventory-search', searchPlaceholder: t('erp.inventory.searchItems') }}
            banner={list.failed ? <InlineNotice variant="error" id="erp-inventory-error">{t('erp.inventory.loadFailed')}</InlineNotice> : undefined}
            table={{
                data: list.rows,
                columns,
                loading: list.loading,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                onRowClick: (row) => onOpen(row.original.id),
                'data-testid': 'erp-inventory-items-table',
                resourceName: (plural) => t(plural ? 'erp.inventory.itemsNoun' : 'erp.inventory.itemNoun'),
                emptyState: (
                    <EmptyState
                        icon={Tag}
                        title={t(filtered ? 'erp.inventory.noMatches' : 'erp.inventory.noItems')}
                        description={t(filtered ? 'erp.inventory.noMatchesDesc' : 'erp.inventory.noItemsDesc')}
                    />
                ),
            }}
            tableFooter={<LoadMoreFooter list={list} id="erp-inventory-items-more" />}
        >
            {open && <ItemSheet key={open} itemId={open} access={access} onClose={() => onOpen(null)} onChanged={list.reload} />}
        </EntityListPage>
    );
}
