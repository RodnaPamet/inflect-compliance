'use client';

/**
 * The purchase orders (Inflect Business P25.3d1): newest first, narrowed by
 * status, supplier and warehouse on the server. An order opens beside the
 * list with everything that can be done with it; a buyer starts a new one
 * here. Nothing is sent to a supplier from here.
 */
import { useCallback, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { formatDate } from '@inflect/ui/lib/format-date';
import { Shop } from '@inflect/ui/components/ui/icons/glyphs/shop';
import type { ErpPurchaseOrderListRow, ErpPurchasingDesk } from '@/app-layer/usecases/erp/purchasing-screens';
import type { Wire } from '@/lib/erp/ledger-ui';
import { PURCHASE_ORDER_STATUS_VARIANT, purchaseMoneyText, purchaseOrderListPath } from '@/lib/erp/purchasing-ui';
import { LoadMoreFooter } from './_shared/LoadMoreFooter';
import { PurchasingNav } from './_shared/PurchasingNav';
import { useErpList, type ErpPage } from './_shared/use-erp-list';
import { useOpenRecord, usePurchasingT } from './_shared/use-purchasing-ui';
import { buildPurchaseOrderFilters, PURCHASE_ORDER_FILTER_KEYS } from './filter-defs';
import { PurchaseOrderModal } from './PurchaseOrderModal';
import { PurchaseOrderSheet } from './PurchaseOrderSheet';

type Row = Wire<ErpPurchaseOrderListRow>;

interface Props {
    desk: Wire<ErpPurchasingDesk>;
    initial: ErpPage<Row>;
    /** The API path the server read `initial` with. */
    initialPath: string;
    serverFilters: Record<string, string>;
    /** The order the URL opened (`order=<id>`), if any. */
    initialOrderId: string | null;
}

function useFilterDefs(desk: Wire<ErpPurchasingDesk>) {
    const t = usePurchasingT();
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(() => buildPurchaseOrderFilters(t, (k) => tGroup(k as Parameters<typeof tGroup>[0]), desk), [t, tGroup, desk]);
}

export function PurchaseOrdersClient(props: Props) {
    const filters = useFilterDefs(props.desk);
    const filterCtx = useFilterContext(filters, [...PURCHASE_ORDER_FILTER_KEYS], { serverFilters: props.serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <PurchaseOrdersInner {...props} />
        </FilterProvider>
    );
}

function PurchaseOrdersInner({ desk, initial, initialPath, initialOrderId }: Props) {
    const t = usePurchasingT();
    const locale = useLocale();
    const filterDefs = useFilterDefs(desk);
    const { state, hasActive } = useFilters();
    const [openId, open] = useOpenRecord('order', initialOrderId);
    const [creating, setCreating] = useState(false);

    const status = state.status?.[0];
    const supplier = state.supplier?.[0];
    const warehouse = state.warehouse?.[0];
    const path = purchaseOrderListPath({ status, supplier, warehouse });
    const pageAfter = useCallback((cursor: string) => purchaseOrderListPath({ status, supplier, warehouse }, cursor), [status, supplier, warehouse]);
    const list = useErpList<Row>(path, pageAfter, { path: initialPath, page: initial });
    // Somebody who only handles the goods reads no price, so the column is left out rather than empty.
    const pricesHidden = list.rows.some((r) => !r.pricesShown);

    const columns = useMemo(
        () =>
            createColumns<Row>([
                {
                    id: 'order',
                    header: t('field.order'),
                    accessorFn: (r) => r.orderNumber,
                    cell: ({ row }) => <span className="whitespace-nowrap font-medium text-content-default">{row.original.orderLabel}</span>,
                },
                {
                    id: 'supplier',
                    header: t('field.supplier'),
                    accessorFn: (r) => r.supplier?.legalName ?? '',
                    cell: ({ row }) => <span className="text-content-default">{row.original.supplier?.legalName ?? t('common.unknownSupplier')}</span>,
                },
                {
                    id: 'status',
                    header: t('field.status'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={PURCHASE_ORDER_STATUS_VARIANT[row.original.status]} size="sm">
                            {t(`orderStatus.${row.original.status}`)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'net',
                    header: t('field.net'),
                    accessorFn: (r) => r.netMinor,
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap tabular-nums text-content-default">
                            {row.original.netMinor !== null && purchaseMoneyText(row.original.netMinor, row.original.currency, locale)}
                        </span>
                    ),
                },
                {
                    id: 'expected',
                    header: t('field.expectedDay'),
                    accessorFn: (r) => r.expectedDay,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.expectedDay)}</span>,
                },
                {
                    id: 'warehouse',
                    header: t('field.warehouse'),
                    accessorFn: (r) => r.warehouse?.warehouseLabel ?? '',
                    cell: ({ row }) => <span className="text-content-muted">{row.original.warehouse?.warehouseLabel ?? '—'}</span>,
                },
                {
                    id: 'lines',
                    header: t('field.lines'),
                    accessorFn: (r) => r.lineCount,
                    cell: ({ row }) => <span className="tabular-nums text-content-muted">{row.original.lineCount}</span>,
                },
            ]).filter((c) => !pricesHidden || c.id !== 'net'),
        [t, locale, pricesHidden],
    );

    return (
        <EntityListPage<Row>
            header={{
                title: t('orders.title'),
                description: t('orders.description'),
                actions: desk.can.purchase ? (
                    <Button variant="primary" icon={<Plus />} onClick={() => setCreating(true)} id="erp-purchase-order-new">
                        {t('orders.new')}
                    </Button>
                ) : undefined,
            }}
            filters={{ defs: filterDefs }}
            banner={
                <div className="space-y-default">
                    <PurchasingNav active="orders" />
                    {list.failed && (
                        <InlineNotice variant="error" id="erp-purchase-orders-error">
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
                'data-testid': 'erp-purchase-orders-table',
                resourceName: (plural) => (plural ? t('orders.resourcePlural') : t('orders.resourceSingular')),
                emptyState: (
                    <EmptyState
                        icon={Shop}
                        title={hasActive ? t('orders.emptyMatchingTitle') : t('orders.emptyTitle')}
                        description={hasActive ? t('common.emptyMatching') : t('orders.emptyDesc')}
                    />
                ),
            }}
            tableFooter={<LoadMoreFooter list={list} id="erp-purchase-orders-more" />}
        >
            {openId && <PurchaseOrderSheet key={openId} orderId={openId} desk={desk} onClose={() => open(null)} onChanged={list.reload} />}
            {desk.can.purchase && (
                <PurchaseOrderModal
                    desk={desk}
                    order={null}
                    open={creating}
                    onClose={() => setCreating(false)}
                    onDone={(orderId) => {
                        setCreating(false);
                        list.reload();
                        open(orderId);
                    }}
                />
            )}
        </EntityListPage>
    );
}
