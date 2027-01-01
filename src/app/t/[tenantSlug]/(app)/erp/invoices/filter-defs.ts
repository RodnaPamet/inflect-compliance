/**
 * The invoice list's filters: the book (when there are several), the state
 * and the kind, each kept in the URL and read by the server.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen, CircleDot, Layers } from 'lucide-react';
import { INVOICE_KINDS, INVOICE_STATUSES } from '@/lib/erp/invoices-ui';

type T = (key: string) => string;

export const ERP_INVOICE_FILTER_KEYS = ['book', 'status', 'kind'] as const;

export interface InvoiceBook { readonly id: string; readonly code: string; readonly entityLabel: string }

export function buildErpInvoiceFilters(t: T, tGroup: T, books: readonly InvoiceBook[]) {
    const words = (prefix: string, keys: readonly string[]) => optionsFromEnum(Object.fromEntries(keys.map((k) => [k, t(`erp.invoices.${prefix}.${k}`)])));
    const shared = { group: tGroup('attributes'), multiple: false, resetBehavior: 'clearable' } as const;
    const defs = createTypedFilterDefs()({
        book: {
            ...shared, icon: BookOpen, label: t('erp.invoices.filters.book'), description: t('erp.invoices.filters.bookDesc'),
            options: books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })),
        },
        status: {
            ...shared, icon: CircleDot, label: t('erp.invoices.filters.status'), description: t('erp.invoices.filters.statusDesc'),
            options: words('status', INVOICE_STATUSES),
        },
        kind: {
            ...shared, icon: Layers, label: t('erp.invoices.filters.kind'), description: t('erp.invoices.filters.kindDesc'),
            options: words('kind', INVOICE_KINDS),
        },
    }).filters;
    return books.length > 1 ? defs : defs.filter((d) => d.key !== 'book');
}
