/**
 * Filters of the stock value page (Inflect Business P26): the book every view
 * reads, then each view's own. All live in the URL and are the API's own
 * filters.
 */
import { createTypedFilterDefs, optionsFromEnum, type FilterDefInput } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen, Calculator, CircleDot, Hourglass, PackageOpen, Warehouse } from 'lucide-react';
import { COST_DECISION_STATUSES, ERP_COST_HOLD_CODES, ERP_COST_METHODS, type StockValueView } from '@/lib/erp/costing/value-ui';

type T = (key: string, values?: Record<string, unknown>) => string;

export const STOCK_VALUE_FILTER_KEYS = ['book', 'warehouse', 'method', 'stock', 'hold', 'decision'] as const;

export interface StockValueFilterOptions {
    view: StockValueView;
    books: ReadonlyArray<{ id: string; code: string; entityLabel: string }>;
    warehouses: ReadonlyArray<{ warehouseId: string; warehouseCode: string }>;
}

function defsInput(t: T, tGroup: (key: string) => string, { view, books, warehouses }: StockValueFilterOptions) {
    const f = (key: string) => ({ label: t(`erp.stockValue.filters.${key}`), description: t(`erp.stockValue.filters.${key}Desc`), group: tGroup('attributes') });
    const one = { multiple: false, resetBehavior: 'clearable' } as const;
    const words = (prefix: string, codes: readonly string[]) => optionsFromEnum(Object.fromEntries(codes.map((c) => [c, t(`erp.stockValue.${prefix}.${c}`)])));
    const warehouse = { ...f('warehouse'), ...one, icon: Warehouse, options: warehouses.map((w) => ({ value: w.warehouseId, label: w.warehouseCode })) };
    const own: Record<StockValueView, Record<string, FilterDefInput>> = {
        values: {
            warehouse,
            method: { ...f('method'), ...one, icon: Calculator, options: words('method', ERP_COST_METHODS) },
            // Without it the list holds only what is in stock.
            stock: { ...f('stock'), ...one, icon: PackageOpen, options: [{ value: 'all', label: t('erp.stockValue.filters.stockAll') }] },
        },
        waiting: { warehouse, hold: { ...f('hold'), ...one, icon: Hourglass, options: words('hold', ERP_COST_HOLD_CODES) } },
        changes: { decision: { ...f('decision'), ...one, icon: CircleDot, options: words('decision', COST_DECISION_STATUSES) } },
        setup: {},
    };
    return {
        book: { ...f('book'), ...one, icon: BookOpen, options: books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })) },
        ...own[view],
    };
}

export function buildStockValueFilters(t: T, tGroup: (key: string) => string, options: StockValueFilterOptions) {
    return createTypedFilterDefs()(defsInput(t, tGroup, options)).filters;
}
