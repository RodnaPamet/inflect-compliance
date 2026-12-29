'use client';

/** The workspace's warehouses and who keeps each one's stock (Inflect Business P25.2c). */
import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Plus, Warehouse } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { WAREHOUSE_STATUS_TONE } from '@/lib/erp/inventory-ui';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import type { WarehouseRow } from '../_shared/stock-types';
import { useErpT } from '../_shared/use-erp-ui';
import { useInventoryList } from './use-inventory-list';
import type { InventoryViewProps } from './view-props';
import { WarehouseModal } from './WarehouseModal';
import { WarehouseSheet } from './WarehouseSheet';
import { writerText } from './writer-text';

export function WarehousesView({ access, defs, sections, initial, open, onOpen }: InventoryViewProps) {
    const t = useErpT();
    const router = useRouter();
    const { list, filtered } = useInventoryList<WarehouseRow>('warehouses', initial);
    const [adding, setAdding] = useState(false);
    const columns = useMemo(
        () =>
            createColumns<WarehouseRow>([
                {
                    id: 'warehouse',
                    header: t('erp.inventory.warehouse'),
                    accessorFn: (r) => r.warehouseCode,
                    cell: ({ row }) => (
                        <div className="min-w-0">
                            <span className="font-mono text-content-emphasis">{row.original.warehouseCode}</span>
                            <p className="line-clamp-1 text-xs text-content-muted">{row.original.warehouseLabel}</p>
                        </div>
                    ),
                },
                {
                    id: 'writer',
                    header: t('erp.inventory.stockKeptBy'),
                    accessorFn: (r) => r.stockAuthority?.writer ?? '',
                    cell: ({ row }) => writerText(t, row.original.stockAuthority),
                },
                {
                    id: 'status',
                    header: t('erp.inventory.status'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => <StatusBadge variant={WAREHOUSE_STATUS_TONE[row.original.status]}>{t(`erp.inventory.warehouseStatus.${row.original.status}`)}</StatusBadge>,
                },
                {
                    id: 'updated',
                    header: t('erp.inventory.changedAt'),
                    accessorFn: (r) => r.updatedAt,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDateTime(row.original.updatedAt)}</span>,
                },
            ]),
        [t],
    );
    // The other sections name warehouses from the server's read, so it is read again after a change.
    const changed = () => {
        list.reload();
        router.refresh();
    };
    return (
        <EntityListPage<WarehouseRow>
            header={{
                title: t('erp.inventory.title'),
                description: t('erp.inventory.warehousesDesc'),
                actions: access.manage ? (
                    <Button variant="primary" icon={<Plus />} onClick={() => setAdding(true)} id="erp-inventory-new-warehouse">
                        {t('erp.inventory.warehouse')}
                    </Button>
                ) : undefined,
            }}
            kpis={sections}
            filters={{ defs }}
            banner={list.failed ? <InlineNotice variant="error" id="erp-inventory-error">{t('erp.inventory.loadFailed')}</InlineNotice> : undefined}
            table={{
                data: list.rows,
                columns,
                loading: list.loading,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                onRowClick: (row) => onOpen(row.original.id),
                'data-testid': 'erp-inventory-warehouses-table',
                resourceName: (plural) => t(plural ? 'erp.inventory.warehousesNoun' : 'erp.inventory.warehouseNoun'),
                emptyState: (
                    <EmptyState
                        icon={Warehouse}
                        title={t(filtered ? 'erp.inventory.noMatches' : 'erp.inventory.noWarehouses')}
                        description={t(filtered ? 'erp.inventory.noMatchesDesc' : 'erp.inventory.noWarehousesDesc')}
                    />
                ),
            }}
            tableFooter={<LoadMoreFooter list={list} id="erp-inventory-warehouses-more" />}
        >
            {open && <WarehouseSheet key={open} warehouseId={open} access={access} onClose={() => onOpen(null)} onChanged={changed} />}
            {adding && (
                <WarehouseModal
                    onClose={() => setAdding(false)}
                    onDone={(id) => {
                        setAdding(false);
                        changed();
                        onOpen(id);
                    }}
                />
            )}
        </EntityListPage>
    );
}
