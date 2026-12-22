'use client';

/** Units reported missing on their way between warehouses, and how each was settled (Inflect Business P25.2c). */
import { useMemo } from 'react';
import { CircleCheck } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { STOCK_EXCEPTION_TONE } from '@/lib/erp/inventory-ui';
import { stockExceptionLabel, stockTransferLabel } from '@/lib/erp/stock-transfers';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import type { ExceptionRow } from '../_shared/stock-types';
import { useErpT } from '../_shared/use-erp-ui';
import { ExceptionSheet } from './ExceptionSheet';
import { useInventoryList } from './use-inventory-list';
import type { InventoryViewProps } from './view-props';

export function ExceptionsView({ access, defs, sections, initial, open, onOpen }: InventoryViewProps) {
    const t = useErpT();
    const { list, filtered } = useInventoryList<ExceptionRow>('exceptions', initial);
    const columns = useMemo(
        () =>
            createColumns<ExceptionRow>([
                {
                    id: 'number',
                    header: t('erp.inventory.number'),
                    accessorFn: (r) => r.exceptionNumber,
                    cell: ({ row }) => <span className="whitespace-nowrap font-mono text-content-emphasis">{stockExceptionLabel(row.original.exceptionNumber)}</span>,
                },
                {
                    id: 'item',
                    header: t('erp.inventory.item'),
                    accessorFn: (r) => r.itemSku,
                    cell: ({ row }) => <span className="font-mono">{row.original.itemSku}</span>,
                },
                {
                    id: 'quantity',
                    header: t('erp.inventory.quantity'),
                    accessorFn: (r) => r.quantity,
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap tabular-nums">{t('erp.inventory.amount', { quantity: row.original.quantity, unit: row.original.unitCode })}</span>
                    ),
                },
                {
                    id: 'transfer',
                    header: t('erp.inventory.transferColumn'),
                    accessorFn: (r) => r.transferNumber,
                    cell: ({ row }) => <span className="font-mono text-content-muted">{stockTransferLabel(row.original.transferNumber)}</span>,
                },
                {
                    id: 'state',
                    header: t('erp.inventory.status'),
                    accessorFn: (r) => r.state,
                    cell: ({ row }) => (
                        <StatusBadge variant={STOCK_EXCEPTION_TONE[row.original.state]}>
                            {row.original.outcome ? t(`erp.inventory.outcome.${row.original.outcome}`) : t(`erp.inventory.exceptionState.${row.original.state}`)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'reported',
                    header: t('erp.inventory.reportedAt'),
                    accessorFn: (r) => r.reportedAt,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDateTime(row.original.reportedAt)}</span>,
                },
            ]),
        [t],
    );
    return (
        <EntityListPage<ExceptionRow>
            header={{ title: t('erp.inventory.title'), description: t('erp.inventory.exceptionsDesc') }}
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
                'data-testid': 'erp-inventory-exceptions-table',
                resourceName: (plural) => t(plural ? 'erp.inventory.exceptions' : 'erp.inventory.exception'),
                emptyState: (
                    <EmptyState
                        icon={CircleCheck}
                        title={t(filtered ? 'erp.inventory.noMatches' : 'erp.inventory.noExceptions')}
                        description={t(filtered ? 'erp.inventory.noMatchesDesc' : 'erp.inventory.noExceptionsDesc')}
                    />
                ),
            }}
            tableFooter={<LoadMoreFooter list={list} id="erp-inventory-exceptions-more" />}
        >
            {open && <ExceptionSheet key={open} exceptionId={open} writesActive={access.writesActive} onClose={() => onOpen(null)} onChanged={list.reload} />}
        </EntityListPage>
    );
}
