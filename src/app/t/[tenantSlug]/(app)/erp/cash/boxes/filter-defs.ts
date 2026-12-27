/**
 * Filters for the cash boxes list (Inflect Business P21): the book and
 * whether closed boxes are shown too, both kept in the URL and read by the
 * server, and a search over the names on the page.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { Archive, BookOpen } from 'lucide-react';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export const CASH_BOX_FILTER_KEYS = ['book', 'closed'] as const;

export interface CashBoxFilterOptions {
    books: ReadonlyArray<{ id: string; code: string; entityLabel: string }>;
}

function cashBoxFilterDefsInput(t: T, tGroup: TGroup, options: CashBoxFilterOptions) {
    return {
        book: {
            label: t('erp.cash.common.book'),
            description: t('erp.cash.common.bookDesc'),
            group: tGroup('attributes'),
            icon: BookOpen,
            options: options.books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })),
            multiple: false,
            resetBehavior: 'clearable',
        },
        closed: {
            label: t('erp.cash.boxes.filterClosed'),
            description: t('erp.cash.boxes.filterClosedDesc'),
            group: tGroup('attributes'),
            icon: Archive,
            options: optionsFromEnum({ true: t('erp.cash.boxes.closedToo') }),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const;
}

export function buildCashBoxFilters(t: T, tGroup: TGroup, options: CashBoxFilterOptions) {
    return createTypedFilterDefs()(cashBoxFilterDefsInput(t, tGroup, options)).filters;
}
