/** What the lists of customers and suppliers are filtered by: the state of a record, and the set of books when there are several. */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen, CircleDot } from 'lucide-react';

type T = (key: string) => string;

export const ERP_PARTY_FILTER_KEYS = ['status', 'book'] as const;

export interface PartyBook {
    readonly id: string;
    readonly code: string;
    readonly entityLabel: string;
}

export function buildErpPartyFilters(t: T, tGroup: T, books: readonly PartyBook[]) {
    const status = {
        label: t('erp.parties.filters.status'),
        description: t('erp.parties.filters.statusDesc'),
        group: tGroup('attributes'),
        icon: CircleDot,
        options: optionsFromEnum({ ACTIVE: t('erp.parties.status.ACTIVE'), ARCHIVED: t('erp.parties.status.ARCHIVED') }),
        multiple: false,
        resetBehavior: 'clearable',
    } as const;
    if (books.length < 2) return createTypedFilterDefs()({ status }).filters;
    return createTypedFilterDefs()({
        status,
        book: {
            label: t('erp.parties.filters.book'),
            description: t('erp.parties.filters.bookDesc'),
            group: tGroup('attributes'),
            icon: BookOpen,
            options: books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })),
            multiple: false,
            resetBehavior: 'clearable',
        },
    }).filters;
}
