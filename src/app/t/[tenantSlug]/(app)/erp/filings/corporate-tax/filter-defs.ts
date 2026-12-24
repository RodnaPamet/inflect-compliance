/**
 * The filters of the corporate tax page (Inflect Business P19): the book and
 * the year decide what the server reads, so both live in the URL.
 */
import { createTypedFilterDefs } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen, CalendarClock } from 'lucide-react';

type T = (key: string) => string;

export const ERP_CIT_FILTER_KEYS = ['book', 'year'] as const;

export interface CitFilterOptions {
    books: ReadonlyArray<{ id: string; code: string; entityLabel: string }>;
    years: readonly string[];
}

export function buildErpCitFilters(t: T, tGroup: T, { books, years }: CitFilterOptions) {
    return createTypedFilterDefs()({
        book: {
            label: t('filters.book'),
            description: t('filters.bookDesc'),
            group: tGroup('attributes'),
            icon: BookOpen,
            options: books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })),
            multiple: false,
            resetBehavior: 'clearable',
        },
        year: {
            label: t('filters.year'),
            description: t('filters.yearDesc'),
            group: tGroup('attributes'),
            icon: CalendarClock,
            options: years.map((y) => ({ value: y, label: y })),
            multiple: false,
            resetBehavior: 'clearable',
        },
    }).filters;
}
