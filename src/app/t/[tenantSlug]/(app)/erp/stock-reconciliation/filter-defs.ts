/**
 * Filters of the stock check page (Inflect Business P26): the book every view
 * reads, and the month of the check. Both live in the URL. The day of the
 * "not billed" view is a day and not a choice from a list, so it has its own
 * field there.
 */
import { createTypedFilterDefs } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen, CalendarClock } from 'lucide-react';
import type { StockCheckView } from '@/lib/erp/costing/check-ui';

type T = (key: string) => string;

export const ERP_STOCK_CHECK_FILTER_KEYS = ['book', 'period'] as const;

export interface StockCheckFilterOptions {
    view: StockCheckView;
    books: ReadonlyArray<{ id: string; code: string; entityLabel: string }>;
    periods: readonly string[];
}

function stockCheckFilterDefsInput(t: T, tGroup: T, { view, books, periods }: StockCheckFilterOptions) {
    const f = (key: string) => ({ label: t(`erp.stockCheck.filters.${key}`), description: t(`erp.stockCheck.filters.${key}Desc`), group: tGroup('attributes') });
    const one = { multiple: false, resetBehavior: 'clearable' } as const;
    return {
        book: { ...f('book'), ...one, icon: BookOpen, options: books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })) },
        ...(view === 'month' ? { period: { ...f('period'), ...one, icon: CalendarClock, options: periods.map((p) => ({ value: p, label: p })) } } : {}),
    };
}

export function buildErpStockCheckFilters(t: T, tGroup: T, options: StockCheckFilterOptions) {
    return createTypedFilterDefs()(stockCheckFilterDefsInput(t, tGroup, options)).filters;
}
