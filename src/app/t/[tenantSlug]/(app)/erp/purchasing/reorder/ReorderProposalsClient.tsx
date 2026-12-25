'use client';

/**
 * The reorder suggestions (Inflect Business P25.3d1). A buyer asks for them
 * one warehouse at a time; each opens beside the list with the figures it was
 * made from and what the stock says now, and becomes one draft order or is
 * dismissed with a reason. Nothing is ordered by itself.
 */
import { useCallback, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { Shop } from '@inflect/ui/components/ui/icons/glyphs/shop';
import type { ErpPurchasingDesk } from '@/app-layer/usecases/erp/purchasing-screens';
import type { ErpReorderProposalView } from '@/app-layer/usecases/erp/reorder-proposals';
import type { Wire } from '@/lib/erp/ledger-ui';
import { quantityText, REORDER_PROPOSAL_STATUS_VARIANT, reorderProposalListPath } from '@/lib/erp/purchasing-ui';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import { PurchasingNav } from '../_shared/PurchasingNav';
import { useErpList, type ErpPage } from '../_shared/use-erp-list';
import { useOpenRecord, usePurchasingT } from '../_shared/use-purchasing-ui';
import { buildReorderProposalFilters, REORDER_PROPOSAL_FILTER_KEYS } from '../filter-defs';
import { AskProposalsModal } from './AskProposalsModal';
import { ReorderProposalSheet } from './ReorderProposalSheet';

type Row = Wire<ErpReorderProposalView>;

interface Props {
    desk: Wire<ErpPurchasingDesk>;
    initial: ErpPage<Row>;
    initialPath: string;
    serverFilters: Record<string, string>;
    initialProposalId: string | null;
}

function useFilterDefs(desk: Wire<ErpPurchasingDesk>) {
    const t = usePurchasingT();
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(() => buildReorderProposalFilters(t, (k) => tGroup(k as Parameters<typeof tGroup>[0]), desk), [t, tGroup, desk]);
}

export function ReorderProposalsClient(props: Props) {
    const filters = useFilterDefs(props.desk);
    const filterCtx = useFilterContext(filters, [...REORDER_PROPOSAL_FILTER_KEYS], { serverFilters: props.serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <ReorderProposalsInner {...props} />
        </FilterProvider>
    );
}

function ReorderProposalsInner({ desk, initial, initialPath, initialProposalId }: Props) {
    const t = usePurchasingT();
    const locale = useLocale();
    const filterDefs = useFilterDefs(desk);
    const { state, hasActive } = useFilters();
    const [openId, open] = useOpenRecord('proposal', initialProposalId);
    const [asking, setAsking] = useState(false);

    const status = state.status?.[0];
    const supplier = state.supplier?.[0];
    const warehouse = state.warehouse?.[0];
    const path = reorderProposalListPath({ status, supplier, warehouse });
    const pageAfter = useCallback((cursor: string) => reorderProposalListPath({ status, supplier, warehouse }, cursor), [status, supplier, warehouse]);
    const list = useErpList<Row>(path, pageAfter, { path: initialPath, page: initial });

    const columns = useMemo(() => {
        const inBase = (r: Row, quantity: string) => t('common.quantity', { quantity: quantityText(quantity, locale), unit: r.item.unit.unitCode });
        return createColumns<Row>([
            {
                id: 'item',
                header: t('field.item'),
                accessorFn: (r) => r.item.itemLabel,
                cell: ({ row }) => (
                    <span className="block min-w-0">
                        <span className="block font-medium text-content-default">{row.original.item.itemLabel}</span>
                        <span className="block text-xs text-content-muted">
                            {row.original.item.sku} · {row.original.proposalLabel}
                        </span>
                    </span>
                ),
            },
            {
                id: 'status',
                header: t('field.status'),
                accessorFn: (r) => r.status,
                cell: ({ row }) => (
                    <StatusBadge variant={REORDER_PROPOSAL_STATUS_VARIANT[row.original.status]} size="sm">
                        {t(`proposalStatus.${row.original.status}`)}
                    </StatusBadge>
                ),
            },
            {
                id: 'suggested',
                header: t('proposals.suggested'),
                accessorFn: (r) => r.orderQuantityText,
                cell: ({ row }) => (
                    <span className="whitespace-nowrap tabular-nums text-content-default">
                        {t('common.quantity', { quantity: quantityText(row.original.orderQuantityText, locale), unit: row.original.orderUnitCode })}
                    </span>
                ),
            },
            {
                id: 'available',
                header: t('proposals.available'),
                accessorFn: (r) => r.availableQuantity,
                cell: ({ row }) => <span className="whitespace-nowrap tabular-nums text-content-default">{inBase(row.original, row.original.availableQuantity)}</span>,
            },
            {
                id: 'reorderPoint',
                header: t('proposals.reorderPoint'),
                accessorFn: (r) => r.reorderPoint,
                cell: ({ row }) => <span className="whitespace-nowrap tabular-nums text-content-muted">{inBase(row.original, row.original.reorderPoint)}</span>,
            },
            {
                id: 'supplier',
                header: t('field.supplier'),
                accessorFn: (r) => r.supplier.legalName,
                cell: ({ row }) => <span className="text-content-default">{row.original.supplier.legalName}</span>,
            },
            {
                id: 'warehouse',
                header: t('field.warehouse'),
                accessorFn: (r) => r.warehouse.warehouseLabel,
                cell: ({ row }) => <span className="text-content-muted">{row.original.warehouse.warehouseLabel}</span>,
            },
            {
                id: 'figuresAt',
                header: t('proposals.figuresAt'),
                accessorFn: (r) => r.figuresAt,
                cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDateTime(row.original.figuresAt)}</span>,
            },
        ]);
    }, [t, locale]);

    return (
        <EntityListPage<Row>
            header={{
                back: { smart: true },
                title: t('proposals.title'),
                description: t('proposals.description'),
                actions: desk.can.purchase ? (
                    <Button variant="primary" onClick={() => setAsking(true)} id="erp-reorder-ask">
                        {t('ask.action')}
                    </Button>
                ) : undefined,
            }}
            filters={{ defs: filterDefs }}
            banner={
                <div className="space-y-default">
                    <PurchasingNav active="reorder" />
                    {list.failed && (
                        <InlineNotice variant="error" id="erp-reorder-error">
                            {t('common.loadFailed')}
                        </InlineNotice>
                    )}
                </div>
            }
            table={{
                data: list.rows,
                columns,
                loading: list.loading,
                getRowId: (r) => r.id,
                onRowClick: (row) => open(row.original.id),
                selectionEnabled: false,
                'data-testid': 'erp-reorder-proposals-table',
                resourceName: (plural) => (plural ? t('proposals.resourcePlural') : t('proposals.resourceSingular')),
                emptyState: (
                    <EmptyState
                        icon={Shop}
                        title={hasActive ? t('proposals.emptyMatchingTitle') : t('proposals.emptyTitle')}
                        description={hasActive ? t('common.emptyMatching') : t('proposals.emptyDesc')}
                    />
                ),
            }}
            tableFooter={<LoadMoreFooter list={list} id="erp-reorder-more" />}
        >
            {openId && <ReorderProposalSheet key={openId} proposalId={openId} mayDecide={desk.can.purchase} onClose={() => open(null)} onChanged={list.reload} />}
            {desk.can.purchase && <AskProposalsModal desk={desk} open={asking} onClose={() => setAsking(false)} onAsked={list.reload} />}
        </EntityListPage>
    );
}
