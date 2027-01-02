/** The filters of the year-end page (Inflect Business P35): the book and the year decide what the server reads, so both live in the URL. */
import { createTypedFilterDefs } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen, CalendarClock } from 'lucide-react';

export const ERP_YEAR_END_FILTER_KEYS = ['book', 'year'] as const;

export interface YearEndFilterOptions {
    books: ReadonlyArray<{ id: string; code: string; entityLabel: string }>;
    years: readonly string[];
}

export function buildErpYearEndFilters(t: (key: string) => string, tGroup: (key: string) => string, { books, years }: YearEndFilterOptions) {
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
    } as const).filters;
}
