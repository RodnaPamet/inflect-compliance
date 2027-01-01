'use client';

/**
 * The items whose value and quantity need a look (Inflect Business P26): on
 * hand by the stock journal beside the quantity that has a value, and what of
 * the gap is explained. A row opens the records behind it.
 */
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns, DataTable } from '@/components/ui/table';
import { Heading } from '@/components/ui/typography';
import { isUnexplained, type StockItemRow } from '@/lib/erp/costing/check-ui';
import { ItemSheet } from './ItemSheet';

export function ItemsTable({
    rows,
    currency,
    hasMore,
    loadingMore,
    onMore,
    open,
    onOpen,
    seesOrders,
}: {
    rows: readonly StockItemRow[];
    currency: string;
    hasMore: boolean;
    loadingMore: boolean;
    onMore: () => void;
    open: StockItemRow | null;
    onOpen: (item: StockItemRow | null) => void;
    seesOrders: boolean;
}) {
    const t = useTranslations('modules');
    const columns = useMemo(() => {
        const quantity = (value: string, unit: string) => <span className="whitespace-nowrap tabular-nums">{t('erp.stockCheck.inUnit', { quantity: value, unit })}</span>;
        return createColumns<StockItemRow>([
            {
                id: 'item',
                header: t('erp.stockCheck.colItem'),
                cell: ({ row }) => (
                    <span className="flex flex-col">
                        <span className="text-content-emphasis">{row.original.sku}</span>
                        <span className="text-xs text-content-muted">{row.original.warehouseCode}</span>
                    </span>
                ),
            },
            { id: 'journal', header: t('erp.stockCheck.item.onHand'), cell: ({ row }) => quantity(row.original.journalQuantity, row.original.unitCode) },
            { id: 'valued', header: t('erp.stockCheck.item.valued'), cell: ({ row }) => quantity(row.original.valuedQuantity, row.original.unitCode) },
            { id: 'late', header: t('erp.stockCheck.item.late'), cell: ({ row }) => quantity(row.original.lateQuantity, row.original.unitCode) },
            { id: 'waiting', header: t('erp.stockCheck.item.waiting'), cell: ({ row }) => quantity(row.original.waitingQuantity, row.original.unitCode) },
            {
                id: 'standing',
                header: t('erp.stockCheck.item.unexplained'),
                cell: ({ row }) =>
                    isUnexplained(row.original) ? (
                        <StatusBadge variant="error">{t('erp.stockCheck.inUnit', { quantity: row.original.unexplainedQuantity, unit: row.original.unitCode })}</StatusBadge>
                    ) : (
                        <StatusBadge variant="neutral">{t('erp.stockCheck.item.explained')}</StatusBadge>
                    ),
            },
        ]);
    }, [t]);
    return (
        <section className="space-y-default" aria-labelledby="erp-stock-check-items-title">
            <div className="space-y-tight">
                <Heading level={2} id="erp-stock-check-items-title">
                    {t('erp.stockCheck.month.items')}
                </Heading>
                <p className="text-sm text-content-muted">{t('erp.stockCheck.month.itemsDesc')}</p>
            </div>
            <DataTable<StockItemRow>
                data={[...rows]}
                columns={columns}
                getRowId={(r) => `${r.warehouseId}:${r.itemId}`}
                selectionEnabled={false}
                onRowClick={(row) => onOpen(row.original)}
                resourceName={() => t('erp.stockCheck.month.items')}
                emptyState={<p className="text-sm text-content-muted">{t(hasMore ? 'erp.stockCheck.month.itemsEmptySoFar' : 'erp.stockCheck.month.itemsEmpty')}</p>}
                data-testid="erp-stock-check-items-table"
            />
            {hasMore && (
                <div className="flex justify-center">
                    <Button variant="secondary" onClick={onMore} loading={loadingMore} disabled={loadingMore} id="erp-stock-check-items-more">
                        {t('erp.stockCheck.showMore')}
                    </Button>
                </div>
            )}
            {open && <ItemSheet item={open} currency={currency} seesOrders={seesOrders} onClose={() => onOpen(null)} />}
        </section>
    );
}
