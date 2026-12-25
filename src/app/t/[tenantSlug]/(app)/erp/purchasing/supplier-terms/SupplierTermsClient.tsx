'use client';

/**
 * The suppliers' terms (Inflect Business P25.3d1): what a supplier sells an
 * item for, in which unit, how little can be ordered and how long it takes.
 * Orders and reorder suggestions start from them; an order already written
 * keeps the price it was written with.
 */
import { useCallback, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { Shop } from '@inflect/ui/components/ui/icons/glyphs/shop';
import type { ErpPurchasingDesk } from '@/app-layer/usecases/erp/purchasing-screens';
import type { ErpSupplierItemTermView } from '@/app-layer/usecases/erp/supplier-terms';
import type { Wire } from '@/lib/erp/ledger-ui';
import { quantityText, supplierTermListPath, unitPriceText } from '@/lib/erp/purchasing-ui';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import { PurchasingNav } from '../_shared/PurchasingNav';
import { useErpList, type ErpPage } from '../_shared/use-erp-list';
import { usePurchasingT } from '../_shared/use-purchasing-ui';
import { buildSupplierTermFilters, SUPPLIER_TERM_FILTER_KEYS } from '../filter-defs';
import { SupplierTermModal } from './SupplierTermModal';

type Row = Wire<ErpSupplierItemTermView>;

interface Props {
    desk: Wire<ErpPurchasingDesk>;
    initial: ErpPage<Row>;
    initialPath: string;
    serverFilters: Record<string, string>;
}

function useFilterDefs(desk: Wire<ErpPurchasingDesk>) {
    const t = usePurchasingT();
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(() => buildSupplierTermFilters(t, (k) => tGroup(k as Parameters<typeof tGroup>[0]), desk), [t, tGroup, desk]);
}

export function SupplierTermsClient(props: Props) {
    const filters = useFilterDefs(props.desk);
    const filterCtx = useFilterContext(filters, [...SUPPLIER_TERM_FILTER_KEYS], { serverFilters: props.serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <SupplierTermsInner {...props} />
        </FilterProvider>
    );
}

function SupplierTermsInner({ desk, initial, initialPath }: Props) {
    const t = usePurchasingT();
    const locale = useLocale();
    const toast = useToast();
    const filterDefs = useFilterDefs(desk);
    const { state, hasActive } = useFilters();
    /** The terms being changed, `new` for ones being written, or nothing. */
    const [editing, setEditing] = useState<Row | 'new' | null>(null);

    const use = state.use?.[0];
    const supplier = state.supplier?.[0];
    const path = supplierTermListPath({ use, supplier });
    const pageAfter = useCallback((cursor: string) => supplierTermListPath({ use, supplier }, cursor), [use, supplier]);
    const list = useErpList<Row>(path, pageAfter, { path: initialPath, page: initial });
    // Somebody who only handles the goods reads no price, so the column is left out rather than empty.
    const pricesHidden = list.rows.some((r) => !r.pricesShown);

    const columns = useMemo(
        () =>
            createColumns<Row>([
                {
                    id: 'item',
                    header: t('field.item'),
                    accessorFn: (r) => r.item.itemLabel,
                    cell: ({ row }) => (
                        <span className="block min-w-0">
                            <span className="block font-medium text-content-default">{row.original.item.itemLabel}</span>
                            <span className="block text-xs text-content-muted">
                                {row.original.item.sku}
                                {row.original.supplierSku ? ` · ${row.original.supplierSku}` : ''}
                            </span>
                        </span>
                    ),
                },
                {
                    id: 'supplier',
                    header: t('field.supplier'),
                    accessorFn: (r) => r.supplier.legalName,
                    cell: ({ row }) => <span className="text-content-default">{row.original.supplier.legalName}</span>,
                },
                {
                    id: 'price',
                    header: t('field.unitPrice'),
                    accessorFn: (r) => r.unitPrice,
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap tabular-nums text-content-default">
                            {row.original.unitPrice !== null &&
                                t('terms.priceFor', { price: unitPriceText(row.original.unitPrice, row.original.currency, locale), unit: row.original.purchaseUnit.unitCode })}
                        </span>
                    ),
                },
                {
                    id: 'minimum',
                    header: t('terms.minimum'),
                    accessorFn: (r) => r.minQuantity,
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap tabular-nums text-content-muted">
                            {t('common.quantity', { quantity: quantityText(row.original.minQuantity, locale), unit: row.original.purchaseUnit.unitCode })}
                        </span>
                    ),
                },
                {
                    id: 'leadTime',
                    header: t('terms.leadTime'),
                    accessorFn: (r) => r.leadTimeDays,
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums text-content-muted">{t('terms.days', { count: row.original.leadTimeDays })}</span>,
                },
                {
                    id: 'use',
                    header: t('field.status'),
                    accessorFn: (r) => (r.active ? 'active' : 'retired'),
                    cell: ({ row }) => (
                        <StatusBadge variant={row.original.active ? 'success' : 'neutral'} size="sm">
                            {t(`use.${row.original.active ? 'active' : 'retired'}`)}
                        </StatusBadge>
                    ),
                },
            ]).filter((c) => !pricesHidden || c.id !== 'price'),
        [t, locale, pricesHidden],
    );

    return (
        <EntityListPage<Row>
            header={{
                back: { smart: true },
                title: t('terms.title'),
                description: t('terms.description'),
                actions: desk.can.purchase ? (
                    <Button variant="primary" icon={<Plus />} onClick={() => setEditing('new')} id="erp-supplier-term-new">
                        {t('terms.new')}
                    </Button>
                ) : undefined,
            }}
            filters={{ defs: filterDefs }}
            banner={
                <div className="space-y-default">
                    <PurchasingNav active="terms" />
                    {list.failed && (
                        <InlineNotice variant="error" id="erp-supplier-terms-error">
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
                onRowClick: desk.can.purchase ? (row) => setEditing(row.original) : undefined,
                selectionEnabled: false,
                'data-testid': 'erp-supplier-terms-table',
                resourceName: (plural) => (plural ? t('terms.resourcePlural') : t('terms.resourceSingular')),
                emptyState: (
                    <EmptyState
                        icon={Shop}
                        title={hasActive ? t('terms.emptyMatchingTitle') : t('terms.emptyTitle')}
                        description={hasActive ? t('common.emptyMatching') : t('terms.emptyDesc')}
                    />
                ),
            }}
            tableFooter={<LoadMoreFooter list={list} id="erp-supplier-terms-more" />}
        >
            {editing && (
                <SupplierTermModal
                    key={editing === 'new' ? 'new' : editing.id}
                    desk={desk}
                    term={editing === 'new' ? null : editing}
                    onClose={() => setEditing(null)}
                    onDone={() => {
                        setEditing(null);
                        list.reload();
                        toast.success(t('terms.saved'));
                    }}
                    onStale={list.reload}
                />
            )}
        </EntityListPage>
    );
}
