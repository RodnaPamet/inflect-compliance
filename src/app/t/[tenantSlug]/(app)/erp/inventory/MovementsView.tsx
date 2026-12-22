'use client';

/** The journal of stock movements, newest first (Inflect Business P25.2c): written once, so a mistake is undone by another movement. */
import { useMemo } from 'react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { Layers } from 'lucide-react';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import type { MovementRow } from '../_shared/stock-types';
import { useErpT } from '../_shared/use-erp-ui';
import { MovementSheet } from './MovementSheet';
import { useInventoryList } from './use-inventory-list';
import type { InventoryViewProps } from './view-props';

export function MovementsView({ access, defs, sections, initial, open, onOpen }: InventoryViewProps) {
    const t = useErpT();
    const { list, filtered } = useInventoryList<MovementRow>('movements', initial);
    const columns = useMemo(
        () =>
            createColumns<MovementRow>([
                {
                    id: 'number',
                    header: t('erp.inventory.number'),
                    accessorFn: (r) => r.movementNumber,
                    cell: ({ row }) => <span className="whitespace-nowrap font-mono text-content-emphasis">{row.original.movementNumber}</span>,
                },
                {
                    id: 'kind',
                    header: t('erp.inventory.kind'),
                    accessorFn: (r) => r.kind,
                    cell: ({ row }) => (
                        <span className="inline-flex flex-wrap items-center gap-tight">
                            {t(`erp.inventory.movementKind.${row.original.kind}`)}
                            {row.original.reversesMovementId && <StatusBadge variant="neutral" size="sm">{t('erp.inventory.reversal')}</StatusBadge>}
                        </span>
                    ),
                },
                { id: 'warehouse', header: t('erp.inventory.warehouse'), accessorFn: (r) => r.warehouseCode },
                {
                    id: 'reference',
                    header: t('erp.inventory.reference'),
                    accessorFn: (r) => r.orderReference ?? r.documentRef ?? '',
                    cell: ({ row }) => <span className="line-clamp-1 break-all text-content-muted">{row.original.orderReference ?? row.original.documentRef ?? '—'}</span>,
                },
                {
                    id: 'occurred',
                    header: t('erp.inventory.happened'),
                    accessorFn: (r) => r.occurredAt,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDateTime(row.original.occurredAt)}</span>,
                },
            ]),
        [t],
    );
    return (
        <EntityListPage<MovementRow>
            header={{ title: t('erp.inventory.title'), description: t('erp.inventory.movementsDesc') }}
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
                'data-testid': 'erp-inventory-movements-table',
                resourceName: (plural) => t(plural ? 'erp.inventory.movements' : 'erp.inventory.movement'),
                emptyState: (
                    <EmptyState
                        icon={Layers}
                        title={t(filtered ? 'erp.inventory.noMatches' : 'erp.inventory.noMovements')}
                        description={t(filtered ? 'erp.inventory.noMatchesDesc' : 'erp.inventory.noMovementsDesc')}
                    />
                ),
            }}
            tableFooter={<LoadMoreFooter list={list} id="erp-inventory-movements-more" />}
        >
            {open && <MovementSheet key={open} movementId={open} access={access} onClose={() => onOpen(null)} />}
        </EntityListPage>
    );
}
