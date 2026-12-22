/**
 * Filters for the bank matches (Inflect Business P20.3): the book and the
 * status, each kept in the URL and read by the server, and a search over the
 * documents inside the pages the server returned.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen, CircleDot } from 'lucide-react';
import { BANK_MATCH_FILTERS } from '@/lib/erp/bank-match-ui';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export const BANK_MATCH_FILTER_KEYS = ['book', 'status'] as const;

export interface BankMatchFilterOptions {
    books: ReadonlyArray<{ id: string; code: string; entityLabel: string }>;
}

function bankMatchFilterDefsInput(t: T, tGroup: TGroup, options: BankMatchFilterOptions) {
    return {
        book: {
            label: t('erp.bankWork.matches.filters.book'),
            description: t('erp.bankWork.matches.filters.bookDesc'),
            group: tGroup('attributes'),
            icon: BookOpen,
            options: options.books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })),
            multiple: false,
            resetBehavior: 'clearable',
        },
        status: {
            label: t('erp.bankWork.matches.filters.status'),
            description: t('erp.bankWork.matches.filters.statusDesc'),
            group: tGroup('attributes'),
            icon: CircleDot,
            options: optionsFromEnum(Object.fromEntries(BANK_MATCH_FILTERS.map((s) => [s, t(`erp.bankWork.matches.status.${s}`)]))),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const;
}

export function buildBankMatchFilters(t: T, tGroup: TGroup, options: BankMatchFilterOptions) {
    return createTypedFilterDefs()(bankMatchFilterDefsInput(t, tGroup, options)).filters;
}
