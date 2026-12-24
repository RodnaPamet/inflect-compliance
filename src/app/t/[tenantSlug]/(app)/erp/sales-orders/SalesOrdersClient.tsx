'use client';

/**
 * ERP's sales orders (Inflect Business P25.3d2): what customers ordered,
 * newest first, by status. An order opens beside the list (`order=<id>` in
 * the URL), where it is confirmed, reserved, sent and taken back. Amounts are
 * what the customer pays; what the goods cost is not on this page.
 */
import { useCallback, useMemo, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { OverflowAction, PrimaryAction } from '@/components/layout/PageActions';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { createColumns } from '@/components/ui/table';
import { EmptyState } from '@/components/ui/empty-state';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { BoxArchive } from '@inflect/ui/components/ui/icons/glyphs/box-archive';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import { useErpList } from '../_shared/use-erp-list';
import { ConfirmRuleModal } from './ConfirmRuleModal';
import { ERP_SALES_ORDER_FILTER_KEYS } from './filter-defs';
import { SalesOrderFormModal } from './SalesOrderFormModal';
import { SalesOrderSheet } from './SalesOrderSheet';
import { SALES_ORDER_STATUS_VARIANT, salesMoneyText, salesOrderListPath, type SalesOrderListPage, type SalesOrderListRow } from './sales-orders-ui';
import { useFilterDefs } from './use-filter-defs';

interface Props {
    initial: SalesOrderListPage;
    /** The API path the server read `initial` with. */
    initialPath: string;
    initialFilters: Record<string, string>;
    /** The order the URL opened (`order=<id>`), if any. */
    initialOrderId: string | null;
    canCreate: boolean;
    canManageOutlets: boolean;
    canSetConfirmRule: boolean;
}

export function SalesOrdersClient(props: Props) {
    const filters = useFilterDefs();
    const filterCtx = useFilterContext(filters, [...ERP_SALES_ORDER_FILTER_KEYS], { serverFilters: props.initialFilters });
    return (
        <FilterProvider value={filterCtx}>
            <SalesOrdersInner {...props} />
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

function SalesOrdersInner({ initial, initialPath, initialOrderId, canCreate, canManageOutlets, canSetConfirmRule }: Props) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const href = useTenantHref();
    const toast = useToast();
    const filterDefs = useFilterDefs();
    const { state, hasActive } = useFilters();
    const [openId, setOpenId] = useState<string | null>(initialOrderId);
    const [creating, setCreating] = useState(false);
    const [settingRule, setSettingRule] = useState(false);

    const status = state.status?.[0];
    const pageAfter = useCallback((cursor: string) => salesOrderListPath(status, cursor), [status]);
    const list = useErpList<SalesOrderListRow>(salesOrderListPath(status), pageAfter, { path: initialPath, page: initial });
    // Somebody who only picks and packs reads no price, so the column is left out rather than empty.
    const pricesHidden = list.rows.some((r) => !r.pricesShown);

    const open = useCallback((id: string | null) => {
        setOpenId(id);
        writeOpenOrder(id);
    }, []);

    const columns = useMemo(
        () =>
            createColumns<SalesOrderListRow>([
                {
                    id: 'order',
                    header: t('erp.salesOrders.col.order'),
                    accessorFn: (r) => r.orderNumber,
                    cell: ({ row }) => <span className="whitespace-nowrap font-medium text-content-default">{row.original.orderLabel}</span>,
                },
                {
                    id: 'customer',
                    header: t('erp.salesOrders.field.customer'),
                    accessorFn: (r) => r.customerLabel ?? '',
                    cell: ({ row }) => (
                        <span className="block min-w-0">
                            <span className="block text-content-default">{row.original.customerLabel ?? t('erp.salesOrders.notShown')}</span>
                            {row.original.customerOrderRef && <span className="block text-xs text-content-muted">{row.original.customerOrderRef}</span>}
                        </span>
                    ),
                },
                {
                    id: 'status',
                    header: t('erp.salesOrders.col.status'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={SALES_ORDER_STATUS_VARIANT[row.original.status]} size="sm">
                            {t(`erp.salesOrders.status.${row.original.status}`)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'net',
                    header: t('erp.salesOrders.col.net'),
                    accessorFn: (r) => r.netMinor,
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap tabular-nums text-content-default">
                            {row.original.netMinor !== null && salesMoneyText(row.original.netMinor, row.original.currency, locale)}
                        </span>
                    ),
                },
                {
                    id: 'ordered',
                    header: t('erp.salesOrders.field.orderedDay'),
                    accessorFn: (r) => r.orderedDay,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.orderedDay)}</span>,
                },
                {
                    id: 'warehouse',
                    header: t('erp.salesOrders.field.warehouse'),
                    accessorFn: (r) => r.warehouseCode ?? '',
                    cell: ({ row }) => <span className="text-content-muted">{row.original.warehouseCode ?? '—'}</span>,
                },
                {
                    id: 'outlet',
                    header: t('erp.salesOrders.field.outlet'),
                    accessorFn: (r) => r.outletRef ?? '',
                    cell: ({ row }) => <span className="text-content-muted">{row.original.outletRef ?? '—'}</span>,
                },
            ]).filter((c) => !pricesHidden || c.id !== 'net'),
        [t, locale, pricesHidden],
    );

    const deliveriesHref = href('/erp/sales-orders/deliveries');
    const outletsHref = href('/erp/sales-orders/outlets');
    return (
        <EntityListPage<SalesOrderListRow>
            header={{
                back: { smart: true },
                title: t('erp.salesOrders.title'),
                description: t('erp.salesOrders.description'),
                actions: (
                    <>
                        <OverflowAction label={t('erp.salesOrders.deliveries.title')} href={deliveriesHref}>
                            <Link href={deliveriesHref} className={buttonVariants({ variant: 'secondary' })} id="erp-sales-orders-deliveries">
                                {t('erp.salesOrders.deliveries.title')}
                            </Link>
                        </OverflowAction>
                        {canManageOutlets && (
                            <OverflowAction label={t('erp.salesOrders.outlets.title')} href={outletsHref}>
                                <Link href={outletsHref} className={buttonVariants({ variant: 'secondary' })} id="erp-sales-orders-outlets">
                                    {t('erp.salesOrders.outlets.title')}
                                </Link>
                            </OverflowAction>
                        )}
                        {canSetConfirmRule && (
                            <OverflowAction label={t('erp.salesOrders.confirmRule.action')} onSelect={() => setSettingRule(true)}>
                                <Button variant="secondary" onClick={() => setSettingRule(true)} id="erp-sales-orders-confirm-rule">
                                    {t('erp.salesOrders.confirmRule.action')}
                                </Button>
                            </OverflowAction>
                        )}
                        {canCreate && (
                            <PrimaryAction>
                                <Button variant="primary" icon={<Plus />} onClick={() => setCreating(true)} id="erp-sales-order-new">
                                    {t('erp.salesOrders.newAction')}
                                </Button>
                            </PrimaryAction>
                        )}
                    </>
                ),
            }}
            filters={{ defs: filterDefs }}
            banner={
                list.failed ? (
                    <InlineNotice variant="error" id="erp-sales-orders-error">
                        {t('erp.salesOrders.loadFailed')}
                    </InlineNotice>
                ) : undefined
            }
            table={{
                data: list.rows,
                columns,
                loading: list.loading,
                getRowId: (r) => r.id,
                onRowClick: (row) => open(row.original.id),
                selectionEnabled: false,
                'data-testid': 'erp-sales-orders-table',
                resourceName: (plural) => (plural ? t('erp.salesOrders.resourcePlural') : t('erp.salesOrders.resourceSingular')),
                emptyState: (
                    <EmptyState
                        icon={BoxArchive}
                        title={hasActive ? t('erp.salesOrders.emptyMatchingTitle') : t('erp.salesOrders.emptyTitle')}
                        description={hasActive ? t('erp.salesOrders.emptyMatchingDesc') : t('erp.salesOrders.emptyDesc')}
                    />
                ),
            }}
            tableFooter={<LoadMoreFooter list={list} id="erp-sales-orders-more" />}
        >
            {openId && <SalesOrderSheet key={openId} orderId={openId} onClose={() => open(null)} onChanged={list.reload} />}
            {settingRule && (
                <ConfirmRuleModal
                    onClose={() => setSettingRule(false)}
                    onDone={() => {
                        toast.success(t('erp.salesOrders.confirmRule.done'));
                        setSettingRule(false);
                    }}
                />
            )}
            {creating && (
                <SalesOrderFormModal
                    onClose={() => setCreating(false)}
                    onChangedMeanwhile={list.reload}
                    onDone={(answer) => {
                        setCreating(false);
                        list.reload();
                        const id = createdOrderId(answer);
                        if (id) open(id);
                    }}
                />
            )}
        </EntityListPage>
    );
}

/** The order a create answered with, so it opens for the person who wrote it. */
function createdOrderId(answer: unknown): string | null {
    const order = (answer as { order?: { id?: unknown } } | null)?.order;
    return typeof order?.id === 'string' ? order.id : null;
}
