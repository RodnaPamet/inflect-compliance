/**
 * Filters for the amounts to pay of an ERP book (Inflect Business P21): the book,
 * the status and the kind, each kept in the URL and read by the server, and a search
 * inside the pages the server returned.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen, CircleDot, Tag } from 'lucide-react';
import { ERP_OBLIGATION_KINDS, ERP_OBLIGATION_STATUSES } from '@/lib/erp/payments';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export const AMOUNT_FILTER_KEYS = ['book', 'status', 'kind'] as const;

export interface AmountFilterOptions {
    books: ReadonlyArray<{ id: string; code: string; entityLabel: string }>;
}

function amountFilterDefsInput(t: T, tGroup: TGroup, options: AmountFilterOptions) {
    return {
        book: {
            label: t('erp.paymentMaster.filters.book'),
            description: t('erp.paymentMaster.amounts.filters.bookDesc'),
            group: tGroup('attributes'),
            icon: BookOpen,
            options: options.books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })),
            multiple: false,
            resetBehavior: 'clearable',
        },
        status: {
            label: t('erp.paymentMaster.filters.status'),
            description: t('erp.paymentMaster.amounts.filters.statusDesc'),
            group: tGroup('attributes'),
            icon: CircleDot,
            options: optionsFromEnum(Object.fromEntries(ERP_OBLIGATION_STATUSES.map((s) => [s, t(`erp.paymentMaster.amounts.status.${s}`)]))),
            multiple: false,
            resetBehavior: 'clearable',
        },
        kind: {
            label: t('erp.paymentMaster.filters.kind'),
            description: t('erp.paymentMaster.amounts.filters.kindDesc'),
            group: tGroup('attributes'),
            icon: Tag,
            options: optionsFromEnum(Object.fromEntries(ERP_OBLIGATION_KINDS.map((k) => [k, t(`erp.paymentMaster.amounts.kind.${k}`)]))),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const;
}

export function buildAmountFilters(t: T, tGroup: TGroup, options: AmountFilterOptions) {
    return createTypedFilterDefs()(amountFilterDefsInput(t, tGroup, options)).filters;
}
