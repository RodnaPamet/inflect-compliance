'use client';

/**
 * What every item is worth, warehouse by warehouse (Inflect Business P26),
 * with the totals of the filter under the list. Items that are out of stock
 * are left out unless the filter asks for them. A row opens what its value is
 * made of.
 */
import { useEffect, useMemo, useState } from 'react';
import { useLocale } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { createColumns } from '@/components/ui/table';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { quantityText, stockValuesPath, unitCostText, valueMoney, type StockValueRow, type StockValuesWire } from '@/lib/erp/costing/value-ui';
import { useErpT } from '../_shared/use-erp-ui';
import type { StockValueViewProps } from './StockValueClient';
import { useValuePages, type PageShape } from './use-value-pages';
import { ValueSheet } from './ValueSheet';

const PAGES: PageShape<StockValuesWire, StockValueRow> = { param: 'cursor', rows: (p) => p.items, next: (p) => p.nextCursor };

export function ValuesView({ bookId, filterDefs, strip, notice, status, seeds, valued, go }: StockValueViewProps) {
    const t = useErpT();
    const locale = useLocale();
    const { state, search } = useFilters();
    const [open, setOpen] = useState<StockValueRow | null>(null);
    const query = { warehouseId: state.warehouse?.[0], costMethod: state.method?.[0], search, withEmpty: state.stock?.[0] === 'all' };
    const list = useValuePages(bookId ? stockValuesPath(bookId, query) : null, PAGES, seeds.values);
    const { reread } = list;
    useEffect(() => {
        if (valued > 0) reread();
    }, [valued, reread]);
    const currency = list.first?.currency ?? 'EUR';

    const columns = useMemo(
        () =>
            createColumns<StockValueRow>([
                {
                    id: 'item',
                    header: t('erp.stockValue.col.item'),
                    accessorFn: (r) => r.sku,
                    cell: ({ row }) => (
                        <span className="flex flex-col">
                            <span className="text-content-emphasis">{row.original.itemLabel}</span>
                            <span className="font-mono text-xs text-content-muted">{row.original.sku}</span>
                        </span>
                    ),
                },
                { id: 'warehouse', header: t('erp.stockValue.col.warehouse'), accessorFn: (r) => r.warehouseCode, cell: ({ row }) => <span className="font-mono text-content-muted">{row.original.warehouseCode}</span> },
                {
                    id: 'quantity',
                    header: t('erp.stockValue.col.quantity'),
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{quantityText(row.original.quantity, row.original.unitCode, locale)}</span>,
                },
                {
                    id: 'unitCost',
                    header: t('erp.stockValue.col.unitCost'),
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums text-content-muted">{unitCostText(row.original.unitCost, currency, locale)}</span>,
                },
                {
                    id: 'value',
                    header: t('erp.stockValue.col.value'),
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums text-content-emphasis">{valueMoney(row.original.valueMinor, currency, locale)}</span>,
                },
                {
                    id: 'writtenDown',
                    header: t('erp.stockValue.col.writtenDown'),
                    cell: ({ row }) =>
                        String(row.original.writtenDownMinor) === '0' ? (
                            <span className="text-content-muted">—</span>
                        ) : (
                            <span className="whitespace-nowrap tabular-nums">{valueMoney(row.original.writtenDownMinor, currency, locale)}</span>
                        ),
                },
                { id: 'method', header: t('erp.stockValue.col.method'), accessorFn: (r) => r.costMethod, cell: ({ row }) => <span className="text-content-muted">{t(`erp.stockValue.method.${row.original.costMethod}`)}</span> },
            ]),
        [t, locale, currency],
    );

    const narrowed = Boolean(query.warehouseId || query.costMethod || search.trim());
    const empty = !bookId
        ? { title: t('erp.stockValue.emptyBooks'), description: t('erp.stockValue.emptyBooksDesc') }
        : narrowed
          ? { title: t('erp.stockValue.values.emptyMatching'), description: t('erp.stockValue.emptyMatchingDesc') }
          : { title: t('erp.stockValue.values.empty'), description: t(status?.ready ? 'erp.stockValue.values.emptyReadyDesc' : 'erp.stockValue.values.emptyDesc') };
    const found = list.first?.found;

    return (
        <EntityListPage<StockValueRow>
            header={{ title: t('erp.stockValue.title'), description: t('erp.stockValue.description') }}
            kpis={strip}
            banner={notice || list.failed ? <>{notice}{list.failed && <InlineNotice variant="error" id="erp-stock-values-failed">{t('erp.stockValue.loadFailed')}</InlineNotice>}</> : undefined}
            filters={{ defs: filterDefs, searchId: 'erp-stock-values-search', searchPlaceholder: t('erp.stockValue.searchPlaceholder') }}
            table={{
                data: list.rows,
                columns,
                loading: list.loading,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                onRowClick: (row) => setOpen(row.original),
                'data-testid': 'erp-stock-values-table',
                resourceName: (plural) => t(plural ? 'erp.stockValue.values.resourcePlural' : 'erp.stockValue.values.resource'),
                emptyState: <EmptyState icon={BulletList} title={empty.title} description={empty.description} />,
            }}
            tableFooter={
                found && found.count > 0 ? (
                    <div className="flex flex-wrap items-center justify-between gap-compact pt-default text-sm" id="erp-stock-values-totals">
                        <span className="text-content-muted">{t('erp.stockValue.values.found', { count: found.count })}</span>
                        <span className="tabular-nums text-content-emphasis">
                            {t('erp.stockValue.values.worth', { amount: valueMoney(found.valueMinor, currency, locale) })}
                            {found.writtenDownMinor !== '0' && ` · ${t('erp.stockValue.values.down', { amount: valueMoney(found.writtenDownMinor, currency, locale) })}`}
                        </span>
                        {list.hasMore && (
                            <Button variant="secondary" size="sm" onClick={() => void list.showMore()} loading={list.loadingMore} disabled={list.loadingMore} id="erp-stock-values-more">
                                {t('erp.stockValue.showMore')}
                            </Button>
                        )}
                    </div>
                ) : undefined
            }
        >
            {open && bookId && <ValueSheet bookId={bookId} row={open} currency={currency} onClose={() => setOpen(null)} onChanges={() => go('changes')} />}
        </EntityListPage>
    );
}
