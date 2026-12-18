'use client';

/**
 * CRM's sales orders (Inflect Business P10.1b): every order the reader may
 * see, newest first, by status. An order opens beside the list
 * (`order=<id>` in the URL) with its lines, its references, the customer's
 * confirmation and its history; confirming, cancelling and handing it to
 * finance are offered as the server decides them. An order is opened from
 * its quote's page. Nothing here sends a message or issues an invoice.
 */
import { useCallback, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { createColumns } from '@/components/ui/table';
import { StatusBadge } from '@/components/ui/status-badge';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { formatDate } from '@inflect/ui/lib/format-date';
import { BoxArchive } from '@inflect/ui/components/ui/icons/glyphs/box-archive';
import type { CrmPage } from '../_shared/crm-ui';
import { useCrmT, useMemberName } from '../_shared/use-crm-ui';
import { useCrmList } from '../_shared/use-crm-list';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import { formatQuoteMinor } from '../quotes/quote-ui';
import { buildCrmOrderFilters, CRM_ORDER_FILTER_KEYS } from './filter-defs';
import { ORDER_STATUS_VARIANT, orderListPath, orderListQuery, type OrderWire } from './order-ui';
import { OrderSheet } from './OrderSheet';

interface Props {
    initial: CrmPage<OrderWire>;
    /** The API path the server read `initial` with. */
    initialPath: string;
    initialFilters: Record<string, string>;
    /** The order the URL opened (`order=<id>`), if any. */
    initialOrderId: string | null;
}

function useFilterDefs() {
    const t = useCrmT();
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(() => buildCrmOrderFilters(t, (k) => tGroup(k as Parameters<typeof tGroup>[0])), [t, tGroup]);
}

export function OrdersClient(props: Props) {
    const filters = useFilterDefs();
    const filterCtx = useFilterContext(filters, [...CRM_ORDER_FILTER_KEYS], { serverFilters: props.initialFilters });
    return (
        <FilterProvider value={filterCtx}>
            <OrdersInner {...props} />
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

function OrdersInner({ initial, initialPath, initialOrderId }: Props) {
    const t = useCrmT();
    const locale = useLocale();
    const filterDefs = useFilterDefs();
    const { state, hasActive } = useFilters();
    const memberName = useMemberName(t('crm.common.unknownMember'));
    const [openId, setOpenId] = useState<string | null>(initialOrderId);

    const query = useMemo(() => orderListQuery({ status: state.status?.[0] }), [state.status]);
    const path = orderListPath(query);
    const pageAfter = useCallback((cursor: string) => orderListPath(query, cursor), [query]);
    const list = useCrmList<OrderWire>(path, pageAfter, { path: initialPath, page: initial });

    const open = useCallback((id: string | null) => {
        setOpenId(id);
        writeOpenOrder(id);
    }, []);

    const columns = useMemo(
        () =>
            createColumns<OrderWire>([
                {
                    id: 'order',
                    header: t('crm.orders.colOrder'),
                    accessorFn: (r) => r.orderNumber,
                    cell: ({ row }) => <span className="font-medium text-content-default">{row.original.orderReference}</span>,
                },
                {
                    id: 'account',
                    header: t('crm.orders.colAccount'),
                    accessorFn: (r) => r.accountName,
                    cell: ({ row }) => (
                        <span className="block min-w-0">
                            <span className="block text-content-default">{row.original.accountName}</span>
                            <span className="block text-xs text-content-muted">{row.original.dealTitle}</span>
                        </span>
                    ),
                },
                {
                    id: 'quote',
                    header: t('crm.orders.colQuote'),
                    accessorFn: (r) => r.quoteNumber,
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap text-content-default">
                            {t('crm.orders.quoteReference', { reference: row.original.quoteReference, revision: row.original.revisionNumber })}
                        </span>
                    ),
                },
                {
                    id: 'gross',
                    header: t('crm.orders.colGross'),
                    accessorFn: (r) => r.grossMinor,
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap tabular-nums text-content-default">
                            {formatQuoteMinor(row.original.grossMinor, row.original.currency, locale)}
                        </span>
                    ),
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
                    id: 'customerReference',
                    header: t('crm.orders.colCustomerReference'),
                    accessorFn: (r) => r.customerReference ?? '',
                    cell: ({ row }) => <span className="text-content-muted">{row.original.customerReference ?? '—'}</span>,
                },
                {
                    id: 'confirmed',
                    header: t('crm.orders.colConfirmed'),
                    accessorFn: (r) => r.confirmedAt ?? '',
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap text-content-muted">{row.original.confirmedAt ? formatDate(row.original.confirmedAt) : '—'}</span>
                    ),
                },
                {
                    id: 'created',
                    header: t('crm.orders.colCreated'),
                    accessorFn: (r) => r.createdAt,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.createdAt)}</span>,
                },
            ]),
        [t, locale],
    );

    return (
        <EntityListPage<OrderWire>
            header={{
                back: { smart: true },
                title: t('crm.orders.title'),
                description: t('crm.orders.description'),
            }}
            filters={{ defs: filterDefs }}
            banner={
                list.failed ? (
                    <InlineNotice variant="error" id="crm-orders-error">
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
                'data-testid': 'crm-orders-table',
                resourceName: (plural) => (plural ? t('crm.orders.resourcePlural') : t('crm.orders.resourceSingular')),
                emptyState: (
                    <EmptyState
                        icon={BoxArchive}
                        title={hasActive ? t('crm.orders.emptyMatchingTitle') : t('crm.orders.emptyTitle')}
                        description={hasActive ? t('crm.orders.emptyMatchingDesc') : t('crm.orders.emptyDesc')}
                    />
                ),
            }}
            tableFooter={<LoadMoreFooter list={list} id="crm-orders-more" />}
        >
            {openId && <OrderSheet key={openId} orderId={openId} memberName={memberName} onClose={() => open(null)} onChanged={list.reload} />}
        </EntityListPage>
    );
}
