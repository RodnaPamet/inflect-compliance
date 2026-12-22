/**
 * Filters for the cash vouchers list (Inflect Business P21): the book, the
 * cash box and the status, each kept in the URL and read by the server, and a
 * search over the vouchers the server returned.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen, CircleDot, Wallet } from 'lucide-react';
import { ERP_CASH_VOUCHER_STATUSES } from '@/lib/erp/cash';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export const CASH_VOUCHER_FILTER_KEYS = ['book', 'box', 'status'] as const;

export interface CashVoucherFilterOptions {
    books: ReadonlyArray<{ id: string; code: string; entityLabel: string }>;
    boxes: ReadonlyArray<{ id: string; label: string }>;
}

function cashVoucherFilterDefsInput(t: T, tGroup: TGroup, options: CashVoucherFilterOptions) {
    return {
        book: {
            label: t('erp.cash.common.book'),
            description: t('erp.cash.common.bookDesc'),
            group: tGroup('attributes'),
            icon: BookOpen,
            options: options.books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })),
            multiple: false,
            resetBehavior: 'clearable',
        },
        box: {
            label: t('erp.cash.common.box'),
            description: t('erp.cash.common.boxDesc'),
            group: tGroup('attributes'),
            icon: Wallet,
            options: options.boxes.map((b) => ({ value: b.id, label: b.label })),
            multiple: false,
            resetBehavior: 'clearable',
        },
        status: {
            label: t('erp.cash.common.status'),
            description: t('erp.cash.vouchers.filterStatusDesc'),
            group: tGroup('attributes'),
            icon: CircleDot,
            options: optionsFromEnum(Object.fromEntries(ERP_CASH_VOUCHER_STATUSES.map((s) => [s, t(`erp.cash.vouchers.status.${s}`)]))),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const;
}

export function buildCashVoucherFilters(t: T, tGroup: TGroup, options: CashVoucherFilterOptions) {
    return createTypedFilterDefs()(cashVoucherFilterDefsInput(t, tGroup, options)).filters;
}
