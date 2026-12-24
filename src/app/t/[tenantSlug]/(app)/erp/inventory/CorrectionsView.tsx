'use client';

/** Corrections of stock (Inflect Business P25.2c): one person prepares, another approves, and only then does stock change. */
import { useMemo, useState } from 'react';
import { PenLine, Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { STOCK_DECISION_TONE } from '@/lib/erp/inventory-ui';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import type { CorrectionRow } from '../_shared/stock-types';
import { useErpT, useMemberName } from '../_shared/use-erp-ui';
import { CorrectionModal } from './CorrectionModal';
import { CorrectionSheet } from './CorrectionSheet';
import { useInventoryList } from './use-inventory-list';
import type { InventoryViewProps } from './view-props';

export function CorrectionsView({ access, warehouses, defs, sections, initial, open, onOpen }: InventoryViewProps) {
    const t = useErpT();
    const memberName = useMemberName(t('erp.inventory.formerMember'));
    const { list, filtered } = useInventoryList<CorrectionRow>('corrections', initial);
    const [adding, setAdding] = useState(false);
    const codes = useMemo(() => new Map(warehouses.map((w) => [w.id, w.warehouseCode])), [warehouses]);
    const columns = useMemo(
        () =>
            createColumns<CorrectionRow>([
                {
                    id: 'number',
                    header: t('erp.inventory.number'),
                    accessorFn: (r) => r.correctionNumber,
                    cell: ({ row }) => <span className="font-mono text-content-emphasis">{row.original.correctionNumber}</span>,
                },
                {
                    id: 'warehouse',
                    header: t('erp.inventory.warehouse'),
                    accessorFn: (r) => codes.get(r.warehouseId) ?? '',
                    cell: ({ row }) => codes.get(row.original.warehouseId) ?? '—',
                },
                {
                    id: 'reason',
                    header: t('erp.inventory.reason'),
                    accessorFn: (r) => r.reasonCode,
                    cell: ({ row }) => t(`erp.inventory.correctionReason.${row.original.reasonCode}`),
                },
                {
                    id: 'status',
                    header: t('erp.inventory.status'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => <StatusBadge variant={STOCK_DECISION_TONE[row.original.status]}>{t(`erp.inventory.decisionStatus.${row.original.status}`)}</StatusBadge>,
                },
                {
                    id: 'prepared',
                    header: t('erp.inventory.preparedBy'),
                    accessorFn: (r) => r.preparedAt,
                    cell: ({ row }) => (
                        <span className="text-content-muted">
                            {memberName(row.original.preparedByUserId)} · <span className="whitespace-nowrap">{formatDateTime(row.original.preparedAt)}</span>
                        </span>
                    ),
                },
            ]),
        [t, codes, memberName],
    );
    const mayAdd = access.manage && access.writesActive && warehouses.some((w) => w.writer === 'ERP' && w.status !== 'ARCHIVED');
    return (
        <EntityListPage<CorrectionRow>
            header={{
                title: t('erp.inventory.title'),
                description: t('erp.inventory.correctionsDesc'),
                actions: mayAdd ? (
                    <Button variant="primary" icon={<Plus />} onClick={() => setAdding(true)} id="erp-inventory-new-correction">
                        {t('erp.inventory.correctionNoun')}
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
                'data-testid': 'erp-inventory-corrections-table',
                resourceName: (plural) => t(plural ? 'erp.inventory.corrections' : 'erp.inventory.correction'),
                emptyState: (
                    <EmptyState
                        icon={PenLine}
                        title={t(filtered ? 'erp.inventory.noMatches' : 'erp.inventory.noCorrections')}
                        description={t(filtered ? 'erp.inventory.noMatchesDesc' : 'erp.inventory.noCorrectionsDesc')}
                    />
                ),
            }}
            tableFooter={<LoadMoreFooter list={list} id="erp-inventory-corrections-more" />}
        >
            {open && <CorrectionSheet key={open} correctionId={open} warehouseCode={(id) => codes.get(id) ?? '—'} writesActive={access.writesActive} onClose={() => onOpen(null)} onChanged={list.reload} />}
            {adding && (
                <CorrectionModal
                    warehouses={warehouses}
                    onClose={() => setAdding(false)}
                    onDone={(id) => {
                        setAdding(false);
                        list.reload();
                        onOpen(id);
                    }}
                />
            )}
        </EntityListPage>
    );
}
