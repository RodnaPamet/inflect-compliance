/** Filters of the move to ERP (Inflect Business P27): the book every view reads. It lives in the URL. */
import { createTypedFilterDefs } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen } from 'lucide-react';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export const ERP_CUTOVER_FILTER_KEYS = ['book'] as const;

export interface CutoverBookOption {
    id: string;
    code: string;
    entityLabel: string;
    archived: boolean;
}

export function buildErpCutoverFilters(t: T, tGroup: TGroup, books: readonly CutoverBookOption[]) {
    return createTypedFilterDefs()({
        book: {
            label: t('erp.close.filters.book'),
            description: t('erp.cutover.filters.bookDesc'),
            group: tGroup('attributes'),
            icon: BookOpen,
            options: books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const).filters;
}
