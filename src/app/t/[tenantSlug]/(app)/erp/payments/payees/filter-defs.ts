/**
 * Filters for the payees of an ERP book (Inflect Business P21): the book,
 * the status and the kind, each kept in the URL and read by the server, and a search
 * inside the pages the server returned.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen, CircleDot, Tag } from 'lucide-react';
import { ERP_PAYEE_KINDS, ERP_PAYEE_STATUSES } from '@/lib/erp/payments';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export const PAYEE_FILTER_KEYS = ['book', 'status', 'kind'] as const;

export interface PayeeFilterOptions {
    books: ReadonlyArray<{ id: string; code: string; entityLabel: string }>;
}

function payeeFilterDefsInput(t: T, tGroup: TGroup, options: PayeeFilterOptions) {
    return {
        book: {
            label: t('erp.paymentMaster.filters.book'),
            description: t('erp.paymentMaster.payees.filters.bookDesc'),
            group: tGroup('attributes'),
            icon: BookOpen,
            options: options.books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })),
            multiple: false,
            resetBehavior: 'clearable',
        },
        status: {
            label: t('erp.paymentMaster.filters.status'),
            description: t('erp.paymentMaster.payees.filters.statusDesc'),
            group: tGroup('attributes'),
            icon: CircleDot,
            options: optionsFromEnum(Object.fromEntries(ERP_PAYEE_STATUSES.map((s) => [s, t(`erp.paymentMaster.payees.status.${s}`)]))),
            multiple: false,
            resetBehavior: 'clearable',
        },
        kind: {
            label: t('erp.paymentMaster.filters.kind'),
            description: t('erp.paymentMaster.payees.filters.kindDesc'),
            group: tGroup('attributes'),
            icon: Tag,
            options: optionsFromEnum(Object.fromEntries(ERP_PAYEE_KINDS.map((k) => [k, t(`erp.paymentMaster.payees.kind.${k}`)]))),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const;
}

export function buildPayeeFilters(t: T, tGroup: TGroup, options: PayeeFilterOptions) {
    return createTypedFilterDefs()(payeeFilterDefsInput(t, tGroup, options)).filters;
}
