/**
 * Filters for the ERP bank overview (Inflect Business P20.3c): the book,
 * kept in the URL and read by the server, and a search over the accounts the
 * server returned.
 */
import { createTypedFilterDefs } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen } from 'lucide-react';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export const ERP_BANK_FILTER_KEYS = ['book'] as const;

export interface BankFilterOptions {
    books: ReadonlyArray<{ id: string; code: string; entityLabel: string }>;
}

function bankFilterDefsInput(t: T, tGroup: TGroup, options: BankFilterOptions) {
    return {
        book: {
            label: t('erp.bank.overview.filterBook'),
            description: t('erp.bank.overview.filterBookDesc'),
            group: tGroup('attributes'),
            icon: BookOpen,
            options: options.books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const;
}

export function buildErpBankFilters(t: T, tGroup: TGroup, options: BankFilterOptions) {
    return createTypedFilterDefs()(bankFilterDefsInput(t, tGroup, options)).filters;
}
