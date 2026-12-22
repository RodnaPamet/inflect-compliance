/**
 * Filters for the ERP journal list (Inflect Business P15.3b): the book, the
 * status, the kind and the period, each kept in the URL and read by the
 * server (the journals route takes them), and a search over number and memo
 * inside the pages the server returned.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen, CalendarClock, CircleDot, Layers } from 'lucide-react';
import { ERP_JOURNAL_KINDS, ERP_JOURNAL_STATUSES } from '@/lib/erp/ledger-ui';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export const ERP_JOURNAL_FILTER_KEYS = ['book', 'status', 'kind', 'period'] as const;

export interface JournalFilterOptions {
    books: ReadonlyArray<{ id: string; code: string; entityLabel: string }>;
    periods: readonly string[];
}

function labels(t: T, prefix: string, keys: readonly string[]): Record<string, string> {
    return Object.fromEntries(keys.map((k) => [k, t(`${prefix}.${k}`)]));
}

function journalFilterDefsInput(t: T, tGroup: TGroup, options: JournalFilterOptions) {
    return {
        book: {
            label: t('erp.journals.filters.book'),
            description: t('erp.journals.filters.bookDesc'),
            group: tGroup('attributes'),
            icon: BookOpen,
            options: options.books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })),
            multiple: false,
            resetBehavior: 'clearable',
        },
        status: {
            label: t('erp.journals.filters.status'),
            description: t('erp.journals.filters.statusDesc'),
            group: tGroup('attributes'),
            icon: CircleDot,
            options: optionsFromEnum(labels(t, 'erp.journals.status', ERP_JOURNAL_STATUSES)),
            multiple: false,
            resetBehavior: 'clearable',
        },
        kind: {
            label: t('erp.journals.filters.kind'),
            description: t('erp.journals.filters.kindDesc'),
            group: tGroup('attributes'),
            icon: Layers,
            options: optionsFromEnum(labels(t, 'erp.journals.kind', ERP_JOURNAL_KINDS)),
            multiple: false,
            resetBehavior: 'clearable',
        },
        period: {
            label: t('erp.journals.filters.period'),
            description: t('erp.journals.filters.periodDesc'),
            group: tGroup('attributes'),
            icon: CalendarClock,
            options: options.periods.map((p) => ({ value: p, label: p })),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const;
}

export function buildErpJournalFilters(t: T, tGroup: TGroup, options: JournalFilterOptions) {
    return createTypedFilterDefs()(journalFilterDefsInput(t, tGroup, options)).filters;
}
