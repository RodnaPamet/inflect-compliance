'use client';

/**
 * The reorder rules (Inflect Business P25.3d1): for one item in one
 * warehouse, the quantity at which it runs low, how much to buy then and
 * from whom. A rule is switched off, never deleted, so the suggestions it
 * made keep their reason.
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
import type { ErpReorderRuleView } from '@/app-layer/usecases/erp/reorder-rules';
import type { Wire } from '@/lib/erp/ledger-ui';
import { quantityText, reorderRuleListPath } from '@/lib/erp/purchasing-ui';
import { LoadMoreFooter } from '../../_shared/LoadMoreFooter';
import { PurchasingNav } from '../../_shared/PurchasingNav';
import { useErpList, type ErpPage } from '../../_shared/use-erp-list';
import { usePurchasingT } from '../../_shared/use-purchasing-ui';
import { buildReorderRuleFilters, REORDER_RULE_FILTER_KEYS } from '../../filter-defs';
import { ReorderRuleModal } from './ReorderRuleModal';

type Row = Wire<ErpReorderRuleView>;

interface Props {
    desk: Wire<ErpPurchasingDesk>;
    initial: ErpPage<Row>;
    initialPath: string;
    serverFilters: Record<string, string>;
}

function useFilterDefs(desk: Wire<ErpPurchasingDesk>) {
    const t = usePurchasingT();
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(() => buildReorderRuleFilters(t, (k) => tGroup(k as Parameters<typeof tGroup>[0]), desk), [t, tGroup, desk]);
}

export function ReorderRulesClient(props: Props) {
    const filters = useFilterDefs(props.desk);
    const filterCtx = useFilterContext(filters, [...REORDER_RULE_FILTER_KEYS], { serverFilters: props.serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <ReorderRulesInner {...props} />
        </FilterProvider>
    );
}

function ReorderRulesInner({ desk, initial, initialPath }: Props) {
    const t = usePurchasingT();
    const locale = useLocale();
    const toast = useToast();
    const filterDefs = useFilterDefs(desk);
    const { state, hasActive } = useFilters();
    /** The rule being changed, `new` for one being written, or nothing. */
    const [editing, setEditing] = useState<Row | 'new' | null>(null);

    const use = state.use?.[0];
    const supplier = state.supplier?.[0];
    const warehouse = state.warehouse?.[0];
    const path = reorderRuleListPath({ use, supplier, warehouse });
    const pageAfter = useCallback((cursor: string) => reorderRuleListPath({ use, supplier, warehouse }, cursor), [use, supplier, warehouse]);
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
                        <span className="block text-xs text-content-muted">{row.original.item.sku}</span>
                    </span>
                ),
            },
            {
                id: 'reorderPoint',
                header: t('proposals.reorderPoint'),
                accessorFn: (r) => r.reorderPoint,
                cell: ({ row }) => <span className="whitespace-nowrap tabular-nums text-content-default">{inBase(row.original, row.original.reorderPoint)}</span>,
            },
            {
                id: 'reorderQuantity',
                header: t('rules.reorderQuantity'),
                accessorFn: (r) => r.reorderQuantity,
                cell: ({ row }) => <span className="whitespace-nowrap tabular-nums text-content-default">{inBase(row.original, row.original.reorderQuantity)}</span>,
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
                id: 'use',
                header: t('field.status'),
                accessorFn: (r) => (r.active ? 'active' : 'retired'),
                cell: ({ row }) => (
                    <StatusBadge variant={row.original.active ? 'success' : 'neutral'} size="sm">
                        {t(`use.${row.original.active ? 'active' : 'retired'}`)}
                    </StatusBadge>
                ),
            },
        ]);
    }, [t, locale]);

    return (
        <EntityListPage<Row>
            header={{
                back: { smart: true },
                title: t('rules.title'),
                description: t('rules.description'),
                actions: desk.can.purchase ? (
                    <Button variant="primary" icon={<Plus />} onClick={() => setEditing('new')} id="erp-reorder-rule-new">
                        {t('rules.new')}
                    </Button>
                ) : undefined,
            }}
            filters={{ defs: filterDefs }}
            banner={
                <div className="space-y-default">
                    <PurchasingNav active="rules" />
                    {list.failed && (
                        <InlineNotice variant="error" id="erp-reorder-rules-error">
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
                'data-testid': 'erp-reorder-rules-table',
                resourceName: (plural) => (plural ? t('rules.resourcePlural') : t('rules.resourceSingular')),
                emptyState: (
                    <EmptyState
                        icon={Shop}
                        title={hasActive ? t('rules.emptyMatchingTitle') : t('rules.emptyTitle')}
                        description={hasActive ? t('common.emptyMatching') : t('rules.emptyDesc')}
                    />
                ),
            }}
            tableFooter={<LoadMoreFooter list={list} id="erp-reorder-rules-more" />}
        >
            {editing && (
                <ReorderRuleModal
                    key={editing === 'new' ? 'new' : editing.id}
                    desk={desk}
                    rule={editing === 'new' ? null : editing}
                    onClose={() => setEditing(null)}
                    onDone={() => {
                        setEditing(null);
                        list.reload();
                        toast.success(t('rules.saved'));
                    }}
                    onStale={list.reload}
                />
            )}
        </EntityListPage>
    );
}
