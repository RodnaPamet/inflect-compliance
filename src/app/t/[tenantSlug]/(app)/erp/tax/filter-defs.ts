/**
 * Filters of the VAT and VIES page (Inflect Business P17): the book and the
 * month every view reads, then one of each view's own: where a document
 * stands, a decision's status, the kind of return. All live in the URL. The
 * document's state is worked out from the month's whole list, which the API
 * returns at once; the other two are the API's own filters.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen, CalendarClock, CircleDot, FileText } from 'lucide-react';
import { TAX_DOCUMENT_STATES, TAX_ENTRY_STATUSES, TAX_SERVICES, type ErpTaxView } from '@/lib/erp/tax-ui';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export const ERP_TAX_FILTER_KEYS = ['book', 'period', 'state', 'status', 'service'] as const;

export interface TaxFilterOptions {
    view: ErpTaxView;
    books: ReadonlyArray<{ id: string; code: string; entityLabel: string }>;
    periods: readonly string[];
}

function labels(t: T, prefix: string, keys: readonly string[]): Record<string, string> {
    return Object.fromEntries(keys.map((k) => [k, t(`${prefix}.${k}`)]));
}

function taxFilterDefsInput(t: T, tGroup: TGroup, { view, books, periods }: TaxFilterOptions) {
    const shared = {
        book: {
            label: t('erp.tax.filters.book'),
            description: t('erp.tax.filters.bookDesc'),
            group: tGroup('attributes'),
            icon: BookOpen,
            options: books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })),
            multiple: false,
            resetBehavior: 'clearable',
        },
        period: {
            label: t('erp.tax.filters.period'),
            description: t('erp.tax.filters.periodDesc'),
            group: tGroup('attributes'),
            icon: CalendarClock,
            options: periods.map((p) => ({ value: p, label: p })),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const;
    const own = {
        documents: {
            state: {
                label: t('erp.tax.filters.state'),
                description: t('erp.tax.filters.stateDesc'),
                group: tGroup('attributes'),
                icon: CircleDot,
                options: optionsFromEnum(labels(t, 'erp.tax.documentState', TAX_DOCUMENT_STATES)),
                multiple: false,
                resetBehavior: 'clearable',
            },
        },
        decisions: {
            status: {
                label: t('erp.tax.filters.status'),
                description: t('erp.tax.filters.statusDesc'),
                group: tGroup('attributes'),
                icon: CircleDot,
                options: optionsFromEnum(labels(t, 'erp.tax.entryStatus', TAX_ENTRY_STATUSES)),
                multiple: false,
                resetBehavior: 'clearable',
            },
        },
        returns: {
            service: {
                label: t('erp.tax.filters.service'),
                description: t('erp.tax.filters.serviceDesc'),
                group: tGroup('attributes'),
                icon: FileText,
                options: optionsFromEnum(labels(t, 'erp.tax.service', TAX_SERVICES)),
                multiple: false,
                resetBehavior: 'clearable',
            },
        },
        setup: {},
    } as const;
    return { ...shared, ...own[view] };
}

export function buildErpTaxFilters(t: T, tGroup: TGroup, options: TaxFilterOptions) {
    return createTypedFilterDefs()(taxFilterDefsInput(t, tGroup, options)).filters;
}
