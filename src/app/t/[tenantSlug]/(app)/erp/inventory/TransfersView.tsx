'use client';

/** Stock on its way between warehouses (Inflect Business P25.2c); one is sent from "Warehouse work". */
import { useMemo } from 'react';
import Link from 'next/link';
import { Truck } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { buttonVariants } from '@/components/ui/button-variants';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { STOCK_TRANSFER_TONE } from '@/lib/erp/inventory-ui';
import { stockTransferLabel } from '@/lib/erp/stock-transfers';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import type { TransferRow } from '../_shared/stock-types';
import { useErpT } from '../_shared/use-erp-ui';
import { TransferSheet } from './TransferSheet';
import { useInventoryList } from './use-inventory-list';
import type { InventoryViewProps } from './view-props';

export function TransfersView({ access, defs, sections, initial, open, onOpen }: InventoryViewProps) {
    const t = useErpT();
    const { tenantSlug } = useTenantContext();
    const { list, filtered } = useInventoryList<TransferRow>('transfers', initial);
    const columns = useMemo(
        () =>
            createColumns<TransferRow>([
                {
                    id: 'number',
                    header: t('erp.inventory.number'),
                    accessorFn: (r) => r.transferNumber,
                    cell: ({ row }) => <span className="whitespace-nowrap font-mono text-content-emphasis">{stockTransferLabel(row.original.transferNumber)}</span>,
                },
                {
                    id: 'route',
                    header: t('erp.inventory.route'),
                    accessorFn: (r) => r.fromWarehouseCode,
                    cell: ({ row }) => t('erp.inventory.fromTo', { from: row.original.fromWarehouseCode, to: row.original.toWarehouseCode }),
                },
                {
                    id: 'status',
                    header: t('erp.inventory.status'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <span className="inline-flex flex-wrap items-center gap-tight">
                            <StatusBadge variant={STOCK_TRANSFER_TONE[row.original.status]}>{t(`erp.inventory.transferStatus.${row.original.status}`)}</StatusBadge>
                            {row.original.openExceptions > 0 && (
                                <StatusBadge variant="warning" size="sm">{t('erp.inventory.openExceptions', { count: row.original.openExceptions })}</StatusBadge>
                            )}
                        </span>
                    ),
                },
                {
                    id: 'sent',
                    header: t('erp.inventory.sentAt'),
                    accessorFn: (r) => r.dispatchedAt,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDateTime(row.original.dispatchedAt)}</span>,
                },
            ]),
        [t],
    );
    return (
        <EntityListPage<TransferRow>
            header={{
                title: t('erp.inventory.title'),
                description: t('erp.inventory.transfersDesc'),
                actions: access.warehouse ? (
                    <Link href={`/t/${tenantSlug}/erp/warehouse?job=transfer`} className={buttonVariants({ variant: 'secondary' })} id="erp-inventory-send-transfer">
                        {t('erp.inventory.sendTransfer')}
                    </Link>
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
                'data-testid': 'erp-inventory-transfers-table',
                resourceName: (plural) => t(plural ? 'erp.inventory.transfers' : 'erp.inventory.transfer'),
                emptyState: (
                    <EmptyState
                        icon={Truck}
                        title={t(filtered ? 'erp.inventory.noMatches' : 'erp.inventory.noTransfers')}
                        description={t(filtered ? 'erp.inventory.noMatchesDesc' : 'erp.inventory.noTransfersDesc')}
                    />
                ),
            }}
            tableFooter={<LoadMoreFooter list={list} id="erp-inventory-transfers-more" />}
        >
            {open && <TransferSheet key={open} transferId={open} writesActive={access.writesActive} onClose={() => onOpen(null)} onChanged={list.reload} />}
        </EntityListPage>
    );
}
