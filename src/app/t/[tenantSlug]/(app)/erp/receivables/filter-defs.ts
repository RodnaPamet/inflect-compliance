/** Filters of the receivables page (Inflect Business P31): company, customer and how late. All live in the URL. */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen, Building2, CalendarClock } from 'lucide-react';
import { OVERDUE_BANDS, type CollectionWire } from '@/lib/erp/collection-ui';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export const ERP_RECEIVABLE_FILTER_KEYS = ['book', 'customer', 'band'] as const;

export interface ReceivableFilterOptions {
    books: ReadonlyArray<{ id: string; code: string; entityLabel: string }>;
    customers: CollectionWire['customers'];
}

export function buildErpReceivableFilters(t: T, tGroup: TGroup, { books, customers }: ReceivableFilterOptions) {
    const one = { group: tGroup('attributes'), multiple: false, resetBehavior: 'clearable' } as const;
    return createTypedFilterDefs()({
        book: {
            ...one, label: t('erp.filings.filters.book'), description: t('erp.receivables.filters.bookDesc'), icon: BookOpen,
            options: books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })),
        },
        customer: {
            ...one, label: t('erp.receivables.filters.customer'), description: t('erp.receivables.filters.customerDesc'), icon: Building2,
            options: customers.map((c) => ({ value: c.id, label: `${c.number} · ${c.name}` })),
        },
        band: {
            ...one, label: t('erp.receivables.filters.band'), description: t('erp.receivables.filters.bandDesc'), icon: CalendarClock,
            options: optionsFromEnum(Object.fromEntries(OVERDUE_BANDS.map((b) => [b, t(`erp.receivables.band.${b}`)]))),
        },
    }).filters;
}
