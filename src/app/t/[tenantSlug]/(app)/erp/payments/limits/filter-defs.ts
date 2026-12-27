/**
 * Filters for the payment limits of an ERP book (Inflect Business P21): the book,
 * the status, each kept in the URL and read by the server, and a search
 * inside the pages the server returned.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen, CircleDot } from 'lucide-react';
import { PAYMENT_LIMIT_STATUSES } from '@/lib/erp/payment-master-ui';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export const LIMIT_FILTER_KEYS = ['book', 'status'] as const;

export interface LimitFilterOptions {
    books: ReadonlyArray<{ id: string; code: string; entityLabel: string }>;
}

function limitFilterDefsInput(t: T, tGroup: TGroup, options: LimitFilterOptions) {
    return {
        book: {
            label: t('erp.paymentMaster.filters.book'),
            description: t('erp.paymentMaster.limits.filters.bookDesc'),
            group: tGroup('attributes'),
            icon: BookOpen,
            options: options.books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })),
            multiple: false,
            resetBehavior: 'clearable',
        },
        status: {
            label: t('erp.paymentMaster.filters.status'),
            description: t('erp.paymentMaster.limits.filters.statusDesc'),
            group: tGroup('attributes'),
            icon: CircleDot,
            options: optionsFromEnum(Object.fromEntries(PAYMENT_LIMIT_STATUSES.map((s) => [s, t(`erp.paymentMaster.limits.status.${s}`)]))),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const;
}

export function buildLimitFilters(t: T, tGroup: TGroup, options: LimitFilterOptions) {
    return createTypedFilterDefs()(limitFilterDefsInput(t, tGroup, options)).filters;
}
