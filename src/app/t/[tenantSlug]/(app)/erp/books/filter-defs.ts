/** The one filter of the set-up page (Inflect Business): the company, when there are several. It lives in the URL. */
import { createTypedFilterDefs } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen } from 'lucide-react';

type T = (key: string) => string;

export const ERP_SETUP_FILTER_KEYS = ['book'] as const;

export function buildErpSetupFilters(t: T, tGroup: T, books: ReadonlyArray<{ id: string; code: string; entityLabel: string }>) {
    return createTypedFilterDefs()({
        book: {
            label: t('erp.setup.filters.book'),
            description: t('erp.setup.filters.bookDesc'),
            group: tGroup('attributes'),
            icon: BookOpen,
            options: books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const).filters;
}
