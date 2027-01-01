/**
 * The filters of the supplier bill list and the protocol list, kept in the
 * URL and read by the server. The book is one only when there are several.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen, Building2, CircleDot } from 'lucide-react';
import { BILL_STATUSES, PROTOCOL_STATUSES } from '@/lib/erp/bills-ui';

type T = (key: string) => string;
export interface FilterOption { id: string; label: string }

export const ERP_BILL_FILTER_KEYS = ['book', 'status', 'supplier'] as const;
export const ERP_PROTOCOL_FILTER_KEYS = ['book', 'status'] as const;

const asOptions = (records: readonly FilterOption[]) => records.map((r) => ({ value: r.id, label: r.label }));

const bookFilter = (t: T, tGroup: T, books: readonly FilterOption[]) =>
    ({
        label: t('erp.bills.filters.book'),
        description: t('erp.bills.filters.bookDesc'),
        group: tGroup('attributes'),
        icon: BookOpen,
        options: asOptions(books),
        multiple: false,
        resetBehavior: 'clearable',
    }) as const;

export function buildErpBillFilters(t: T, tGroup: T, books: readonly FilterOption[], suppliers: readonly FilterOption[], suppliersCut: boolean) {
    const own = {
        status: {
            label: t('erp.bills.filters.status'),
            description: t('erp.bills.filters.statusDesc'),
            group: tGroup('attributes'),
            icon: CircleDot,
            options: optionsFromEnum(Object.fromEntries(BILL_STATUSES.map((s) => [s, t(`erp.bills.status.${s}`)]))),
            multiple: false,
            resetBehavior: 'clearable',
        },
        supplier: {
            label: t('erp.bills.filters.supplier'),
            description: t(suppliersCut ? 'erp.bills.filters.supplierCut' : 'erp.bills.filters.supplierDesc'),
            group: tGroup('attributes'),
            icon: Building2,
            options: asOptions(suppliers),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const;
    if (books.length < 2) return createTypedFilterDefs()(own).filters;
    return createTypedFilterDefs()({ book: bookFilter(t, tGroup, books), ...own }).filters;
}

export function buildErpProtocolFilters(t: T, tGroup: T, books: readonly FilterOption[]) {
    const own = {
        status: {
            label: t('erp.bills.filters.status'),
            description: t('erp.bills.filters.protocolStatusDesc'),
            group: tGroup('attributes'),
            icon: CircleDot,
            options: optionsFromEnum(Object.fromEntries(PROTOCOL_STATUSES.map((s) => [s, t(`erp.bills.protocolStatus.${s}`)]))),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const;
    if (books.length < 2) return createTypedFilterDefs()(own).filters;
    return createTypedFilterDefs()({ book: bookFilter(t, tGroup, books), ...own }).filters;
}
