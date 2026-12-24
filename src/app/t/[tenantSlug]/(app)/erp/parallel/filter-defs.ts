/**
 * The one filter of the trial-month page (Inflect Business P27.2): the book
 * all three views read. It lives in the URL.
 */
import { createTypedFilterDefs } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen } from 'lucide-react';

type T = (key: string, values?: Record<string, unknown>) => string;

export const ERP_PARALLEL_FILTER_KEYS = ['book'] as const;

export interface ParallelBook {
    id: string;
    code: string;
    entityLabel: string;
    archived: boolean;
}

export function buildErpParallelFilters(t: T, tGroup: (key: string) => string, books: readonly ParallelBook[]) {
    return createTypedFilterDefs()({
        book: {
            label: t('erp.parallel.filters.book'),
            description: t('erp.parallel.filters.bookDesc'),
            group: tGroup('attributes'),
            icon: BookOpen,
            options: books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })),
            multiple: false,
            resetBehavior: 'clearable',
        },
    }).filters;
}
