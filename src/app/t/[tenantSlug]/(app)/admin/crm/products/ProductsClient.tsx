'use client';

/**
 * CRM's product catalogue, the editor (Inflect Business P06.3d): the
 * products a quote line may start from, by name, with their unit, price and
 * tax rate. A sales manager adds a product, edits one, or retires it by
 * switching off "offered in new quotes"; retired products are listed only
 * when the filter asks for them. A product edit never moves a quote: each
 * revision keeps the price it was written with.
 *
 * The list is the seller read (`GET /crm/products`), a page at a time; the
 * first page is the server's when the filters are the ones it read with.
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
import { apiGet } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { buildCrmProductFilters, CRM_PRODUCT_FILTER_KEYS } from './filter-defs';
import { ProductFormModal } from './ProductFormModal';
import { formatUnitPrice, productListPath, productListQuery, type ProductPage, type ProductRow } from './product-settings-ui';

interface Props {
    tenantSlug: string;
    initial: ProductPage;
    /** The API path the server read `initial` with. */
    initialPath: string;
    initialFilters: Record<string, string>;
    /** A new product's tax rate, from the quote settings. */
    defaultTaxRatePercent: string;
}

function useFilterDefs() {
    // Its own identifiers: one binding per name keeps the file readable to i18n-keys-resolve.
    const tFilter = useTranslations('modules');
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(
        () =>
            buildCrmProductFilters(
                (k, v) => tFilter(k as Parameters<typeof tFilter>[0], v as never),
                (k) => tGroup(k as Parameters<typeof tGroup>[0]),
            ),
        [tFilter, tGroup],
    );
}

export function ProductsClient(props: Props) {
    const filters = useFilterDefs();
    const filterCtx = useFilterContext(filters, [...CRM_PRODUCT_FILTER_KEYS], { serverFilters: props.initialFilters });
    return (
        <FilterProvider value={filterCtx}>
            <ProductsInner {...props} />
        </FilterProvider>
    );
}

type Dialog = { mode: 'add' } | { mode: 'edit'; product: ProductRow };
type Notice = { variant: 'success' | 'warning'; text: string };

function ProductsInner({ tenantSlug, initial, initialPath, defaultTaxRatePercent }: Props) {
    const t = useTranslations('modules');
    const ta = useTranslations('admin');
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const filterDefs = useFilterDefs();
    const { state, hasActive, search } = useFilters();
    const [dialog, setDialog] = useState<Dialog | null>(null);
    const [notice, setNotice] = useState<Notice | null>(null);

    const query = useMemo(() => productListQuery({ retired: state.retired?.[0], q: search }), [state.retired, search]);
    const path = productListPath(query);
    const first = useTenantSWR<ProductPage>(path, { fallbackData: path === initialPath ? initial : undefined });
    // Pages after the first, kept only for the path they were read with.
    const [more, setMore] = useState<{ path: string; products: ProductRow[]; cursor: string | null } | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const [moreFailed, setMoreFailed] = useState(false);
    const extra = more?.path === path ? more : null;
    const rows = useMemo(() => [...(first.data?.products ?? []), ...(extra?.products ?? [])], [first.data, extra]);
    const cursor = extra ? extra.cursor : first.data?.nextCursor ?? null;

    const loadMore = useCallback(() => {
        if (!cursor) return;
        setLoadingMore(true);
        setMoreFailed(false);
        apiGet<ProductPage>(apiUrl(productListPath(query, cursor)))
            .then((page) =>
                setMore((prev) => ({
                    path,
                    products: [...(prev?.path === path ? prev.products : []), ...page.products],
                    cursor: page.nextCursor,
                })),
            )
            .catch(() => setMoreFailed(true))
            .finally(() => setLoadingMore(false));
    }, [cursor, apiUrl, query, path]);

    const { mutate } = first;
    const reload = useCallback(() => {
        setMore(null);
        void mutate();
    }, [mutate]);

    const columns = useMemo(
        () =>
            createColumns<ProductRow>([
                {
                    id: 'name',
                    header: t('crm.settings.products.colName'),
                    accessorFn: (r) => r.productName,
                    cell: ({ row }) => <span className="font-medium text-content-default">{row.original.productName}</span>,
                },
                {
                    id: 'unit',
                    header: t('crm.settings.products.colUnit'),
                    accessorFn: (r) => r.unitLabel,
                    cell: ({ row }) => <span className="text-content-muted">{row.original.unitLabel}</span>,
                },
                {
                    id: 'price',
                    header: t('crm.settings.products.colPrice'),
                    accessorFn: (r) => r.unitPrice,
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap tabular-nums text-content-default">
                            {formatUnitPrice(row.original.unitPrice, row.original.currency, locale)}
                        </span>
                    ),
                },
                {
                    id: 'tax',
                    header: t('crm.settings.products.colTax'),
                    accessorFn: (r) => r.taxRateBp,
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap tabular-nums text-content-muted">
                            {t('crm.settings.products.taxRate', { rate: row.original.taxRatePercent })}
                        </span>
                    ),
                },
                {
                    id: 'status',
                    header: t('crm.settings.products.colStatus'),
                    accessorFn: (r) => (r.active ? 1 : 0),
                    cell: ({ row }) => (
                        <StatusBadge variant={row.original.active ? 'success' : 'neutral'} size="sm">
                            {row.original.active ? t('crm.settings.products.statusActive') : t('crm.settings.products.statusRetired')}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'updated',
                    header: t('crm.settings.products.colUpdated'),
                    accessorFn: (r) => r.updatedAt,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.updatedAt)}</span>,
                },
            ]),
        [t, locale],
    );

    return (
        <EntityListPage<ProductRow>
            header={{
                breadcrumbs: [
                    { label: ta('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                    { label: ta('title'), href: `/t/${tenantSlug}/admin` },
                    { label: t('crm.settings.products.breadcrumb') },
                ],
                back: { smart: true },
                title: t('crm.settings.products.title'),
                description: t('crm.settings.products.description'),
                actions: (
                    <Button
                        variant="secondary"
                        icon={<Plus />}
                        onClick={() => {
                            setNotice(null);
                            setDialog({ mode: 'add' });
                        }}
                        id="crm-product-add"
                    >
                        {t('crm.settings.products.add')}
                    </Button>
                ),
            }}
            filters={{
                defs: filterDefs,
                searchId: 'crm-products-search',
                searchPlaceholder: t('crm.settings.products.searchPlaceholder'),
            }}
            banner={
                first.error && !first.data ? (
                    <InlineNotice variant="error" id="crm-products-error">
                        {t('crm.common.loadFailed')}
                    </InlineNotice>
                ) : notice ? (
                    <InlineNotice variant={notice.variant} id="crm-products-notice">
                        {notice.text}
                    </InlineNotice>
                ) : undefined
            }
            table={{
                data: rows,
                columns,
                getRowId: (r) => r.id,
                onRowClick: (row) => {
                    setNotice(null);
                    setDialog({ mode: 'edit', product: row.original });
                },
                selectionEnabled: false,
                'data-testid': 'crm-products-table',
                resourceName: (plural) => (plural ? t('crm.settings.products.resourcePlural') : t('crm.settings.products.resourceSingular')),
                emptyState: (
                    <EmptyState
                        title={hasActive ? t('crm.settings.products.emptyMatchingTitle') : t('crm.settings.products.emptyTitle')}
                        description={hasActive ? t('crm.settings.products.emptyMatchingDesc') : t('crm.settings.products.emptyDesc')}
                    />
                ),
            }}
            tableFooter={
                cursor ? (
                    <div className="flex flex-col items-center gap-tight pt-3">
                        <Button variant="secondary" size="sm" onClick={loadMore} disabled={loadingMore} loading={loadingMore} id="crm-products-more">
                            {t('crm.common.loadMore')}
                        </Button>
                        {moreFailed && (
                            <p className="text-xs text-content-error" role="alert">
                                {t('crm.common.loadMoreFailed')}
                            </p>
                        )}
                    </div>
                ) : undefined
            }
        >
            {dialog && (
                <ProductFormModal
                    key={dialog.mode === 'edit' ? `edit-${dialog.product.id}-${dialog.product.version}` : 'add'}
                    product={dialog.mode === 'edit' ? dialog.product : null}
                    defaultTaxRatePercent={defaultTaxRatePercent}
                    onClose={() => setDialog(null)}
                    onSaved={(saved) => {
                        setDialog(null);
                        setNotice({
                            variant: 'success',
                            text: t('crm.settings.products.saved', { name: saved.productName }),
                        });
                        reload();
                    }}
                    onStale={() => {
                        setDialog(null);
                        setNotice({ variant: 'warning', text: t('crm.settings.products.stale') });
                        reload();
                    }}
                />
            )}
        </EntityListPage>
    );
}
