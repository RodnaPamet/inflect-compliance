/**
 * Filters for the ERP general ledger (Inflect Business P15.3b): the book,
 * the first and last period of the window and the currency, each kept in the
 * URL and read by the server (the trial balance route takes the window), and
 * a search over code and name inside the rows the server returned.
 */
import { createTypedFilterDefs } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen, CalendarClock, CalendarRange, Coins } from 'lucide-react';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export const ERP_LEDGER_FILTER_KEYS = ['book', 'from', 'to', 'currency'] as const;

export interface LedgerFilterOptions {
    books: ReadonlyArray<{ id: string; code: string; entityLabel: string }>;
    periods: readonly string[];
    currencies: readonly string[];
}

function ledgerFilterDefsInput(t: T, tGroup: TGroup, options: LedgerFilterOptions) {
    const periods = options.periods.map((p) => ({ value: p, label: p }));
    return {
        book: {
            label: t('erp.ledger.filters.book'),
            description: t('erp.ledger.filters.bookDesc'),
            group: tGroup('attributes'),
            icon: BookOpen,
            options: options.books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })),
            multiple: false,
            resetBehavior: 'clearable',
        },
        from: {
            label: t('erp.ledger.filters.from'),
            description: t('erp.ledger.filters.fromDesc'),
            group: tGroup('attributes'),
            icon: CalendarClock,
            options: periods,
            multiple: false,
            resetBehavior: 'clearable',
        },
        to: {
            label: t('erp.ledger.filters.to'),
            description: t('erp.ledger.filters.toDesc'),
            group: tGroup('attributes'),
            icon: CalendarRange,
            options: periods,
            multiple: false,
            resetBehavior: 'clearable',
        },
        currency: {
            label: t('erp.ledger.filters.currency'),
            description: t('erp.ledger.filters.currencyDesc'),
            group: tGroup('attributes'),
            icon: Coins,
            options: options.currencies.map((c) => ({ value: c, label: c })),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const;
}

export function buildErpLedgerFilters(t: T, tGroup: TGroup, options: LedgerFilterOptions) {
    return createTypedFilterDefs()(ledgerFilterDefsInput(t, tGroup, options)).filters;
}
