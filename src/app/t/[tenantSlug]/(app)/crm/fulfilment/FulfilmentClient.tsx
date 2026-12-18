'use client';

/**
 * CRM's fulfilment (Inflect Business P10.3b): every confirmed order the
 * warehouse works, newest first, by status, with the customer's name and the
 * references it is delivered against. No price, discount, account or note is
 * read for it: the server leaves them out. An order opens beside the list
 * (`order=<id>` in the URL) with its lines, its deliveries and returns and its
 * delivery notes; a note is issued there, once per delivery.
 */
import { useCallback, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { createColumns } from '@/components/ui/table';
import { StatusBadge } from '@/components/ui/status-badge';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { formatDate } from '@inflect/ui/lib/format-date';
import { BoxArchive } from '@inflect/ui/components/ui/icons/glyphs/box-archive';
import type { CrmFulfilmentOrderView } from '@/app-layer/usecases/crm/delivery-notes';
import { fulfilmentListPath, fulfilmentListQuery, type Wire } from '@/lib/crm/delivery-note/screens';
import type { CrmPage } from '../_shared/crm-ui';
import { useCrmT } from '../_shared/use-crm-ui';
import { useCrmList } from '../_shared/use-crm-list';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import { ORDER_STATUS_VARIANT } from '../orders/order-ui';
import { buildCrmFulfilmentFilters, CRM_FULFILMENT_FILTER_KEYS } from './filter-defs';
import { FulfilmentOrderSheet } from './FulfilmentOrderSheet';

export type FulfilmentOrderWire = Wire<CrmFulfilmentOrderView>;

interface Props {
    initial: CrmPage<FulfilmentOrderWire>;
    /** The API path the server read `initial` with. */
    initialPath: string;
    initialFilters: Record<string, string>;
    /** The order the URL opened (`order=<id>`), if any. */
    initialOrderId: string | null;
}

function useFilterDefs() {
    const t = useCrmT();
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(() => buildCrmFulfilmentFilters(t, (k) => tGroup(k as Parameters<typeof tGroup>[0])), [t, tGroup]);
}

export function FulfilmentClient(props: Props) {
    const filters = useFilterDefs();
    const filterCtx = useFilterContext(filters, [...CRM_FULFILMENT_FILTER_KEYS], { serverFilters: props.initialFilters });
    return (
        <FilterProvider value={filterCtx}>
            <FulfilmentInner {...props} />
        </FilterProvider>
    );
}

/** Keep the open order in the URL without a navigation, so a reload or a shared link opens it again. */
function writeOpenOrder(id: string | null): void {
    const url = new URL(window.location.href);
    if (id) url.searchParams.set('order', id);
    else url.searchParams.delete('order');
    window.history.replaceState(window.history.state, '', url.toString());
}

function FulfilmentInner({ initial, initialPath, initialOrderId }: Props) {
    const t = useCrmT();
    const filterDefs = useFilterDefs();
    const { state, hasActive } = useFilters();
    const [openId, setOpenId] = useState<string | null>(initialOrderId);

    const query = useMemo(() => fulfilmentListQuery({ status: state.status?.[0] }), [state.status]);
    const path = fulfilmentListPath(query);
    const pageAfter = useCallback((cursor: string) => fulfilmentListPath(query, cursor), [query]);
    const list = useCrmList<FulfilmentOrderWire>(path, pageAfter, { path: initialPath, page: initial });

    const open = useCallback((id: string | null) => {
        setOpenId(id);
        writeOpenOrder(id);
    }, []);

    const columns = useMemo(
        () =>
            createColumns<FulfilmentOrderWire>([
                {
                    id: 'order',
                    header: t('crm.orders.colOrder'),
                    accessorFn: (r) => r.orderNumber,
                    cell: ({ row }) => <span className="font-medium text-content-default">{row.original.orderReference}</span>,
                },
                {
                    id: 'buyer',
                    header: t('crm.fulfilment.colBuyer'),
                    accessorFn: (r) => r.buyerName,
                    cell: ({ row }) => <span className="text-content-default">{row.original.buyerName}</span>,
                },
                {
                    id: 'status',
                    header: t('crm.orders.colStatus'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={ORDER_STATUS_VARIANT[row.original.status]} size="sm">
                            {t(`crm.orders.status.${row.original.status}`)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'lines',
                    header: t('crm.fulfilment.colLines'),
                    accessorFn: (r) => r.lineCount,
                    cell: ({ row }) => <span className="tabular-nums text-content-default">{row.original.lineCount}</span>,
                },
                {
                    id: 'customerReference',
                    header: t('crm.orders.colCustomerReference'),
                    accessorFn: (r) => r.customerReference ?? '',
                    cell: ({ row }) => <span className="text-content-muted">{row.original.customerReference ?? '—'}</span>,
                },
                {
                    id: 'shopReference',
                    header: t('crm.fulfilment.colShopReference'),
                    accessorFn: (r) => r.shopReference ?? '',
                    cell: ({ row }) => <span className="text-content-muted">{row.original.shopReference ?? '—'}</span>,
                },
                {
                    id: 'confirmed',
                    header: t('crm.orders.colConfirmed'),
                    accessorFn: (r) => r.confirmedAt ?? '',
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap text-content-muted">{row.original.confirmedAt ? formatDate(row.original.confirmedAt) : '—'}</span>
                    ),
                },
            ]),
        [t],
    );

    return (
        <EntityListPage<FulfilmentOrderWire>
            header={{
                back: { smart: true },
                title: t('crm.fulfilment.title'),
                description: t('crm.fulfilment.description'),
            }}
            filters={{ defs: filterDefs }}
            banner={
                list.failed ? (
                    <InlineNotice variant="error" id="crm-fulfilment-error">
                        {t('crm.common.loadFailed')}
                    </InlineNotice>
                ) : undefined
            }
            table={{
                data: list.rows,
                columns,
                getRowId: (r) => r.id,
                onRowClick: (row) => open(row.original.id),
                selectionEnabled: false,
                'data-testid': 'crm-fulfilment-table',
                resourceName: (plural) => (plural ? t('crm.orders.resourcePlural') : t('crm.orders.resourceSingular')),
                emptyState: (
                    <EmptyState
                        icon={BoxArchive}
                        title={hasActive ? t('crm.orders.emptyMatchingTitle') : t('crm.fulfilment.emptyTitle')}
                        description={hasActive ? t('crm.orders.emptyMatchingDesc') : t('crm.fulfilment.emptyDesc')}
                    />
                ),
            }}
            tableFooter={<LoadMoreFooter list={list} id="crm-fulfilment-more" />}
        >
            {openId && <FulfilmentOrderSheet key={openId} orderId={openId} onClose={() => open(null)} onChanged={list.reload} />}
        </EntityListPage>
    );
}
