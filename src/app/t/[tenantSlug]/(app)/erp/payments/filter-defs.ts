/**
 * Filters for the payment batches (Inflect Business P21.4): the book, the
 * status and what the batch pays, each kept in the URL and read by the
 * server, and a search inside the pages the server returned.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen, CircleDot, Tag } from 'lucide-react';
import { ERP_BATCH_KINDS, ERP_BATCH_STATUSES } from '@/lib/erp/payments';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export const PAYMENT_BATCH_FILTER_KEYS = ['book', 'status', 'kind'] as const;

export interface PaymentBatchFilterOptions {
    books: ReadonlyArray<{ id: string; code: string; entityLabel: string }>;
}

function paymentBatchFilterDefsInput(t: T, tGroup: TGroup, options: PaymentBatchFilterOptions) {
    return {
        book: {
            label: t('erp.payments.filters.book'),
            description: t('erp.payments.filters.bookDesc'),
            group: tGroup('attributes'),
            icon: BookOpen,
            options: options.books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })),
            multiple: false,
            resetBehavior: 'clearable',
        },
        status: {
            label: t('erp.payments.filters.status'),
            description: t('erp.payments.filters.statusDesc'),
            group: tGroup('attributes'),
            icon: CircleDot,
            options: optionsFromEnum(Object.fromEntries(ERP_BATCH_STATUSES.map((s) => [s, t(`erp.payments.status.${s}`)]))),
            multiple: false,
            resetBehavior: 'clearable',
        },
        kind: {
            label: t('erp.payments.filters.kind'),
            description: t('erp.payments.filters.kindDesc'),
            group: tGroup('attributes'),
            icon: Tag,
            options: optionsFromEnum(Object.fromEntries(ERP_BATCH_KINDS.map((k) => [k, t(`erp.payments.kind.${k}`)]))),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const;
}

export function buildPaymentBatchFilters(t: T, tGroup: TGroup, options: PaymentBatchFilterOptions) {
    return createTypedFilterDefs()(paymentBatchFilterDefsInput(t, tGroup, options)).filters;
}
