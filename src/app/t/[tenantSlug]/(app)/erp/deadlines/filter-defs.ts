/** Filters of the deadlines page (Inflect Business P30): company, year, authority and how a duty stands. All live in the URL. */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen, CalendarClock, CircleDot, Landmark } from 'lucide-react';
import { DUTY_AUTHORITIES, DUTY_SHOWN } from '@/lib/erp/duties/duties-ui';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export const ERP_DEADLINE_FILTER_KEYS = ['book', 'year', 'authority', 'standing'] as const;

export interface DeadlineFilterOptions {
    books: ReadonlyArray<{ id: string; code: string; entityLabel: string }>;
    years: readonly string[];
}

const labels = (t: T, prefix: string, keys: readonly string[]) => Object.fromEntries(keys.map((k) => [k, t(`${prefix}.${k}`)]));

export function buildErpDeadlineFilters(t: T, tGroup: TGroup, { books, years }: DeadlineFilterOptions) {
    const one = { group: tGroup('attributes'), multiple: false, resetBehavior: 'clearable' } as const;
    return createTypedFilterDefs()({
        book: {
            ...one, label: t('erp.filings.filters.book'), description: t('erp.filings.filters.bookDesc'), icon: BookOpen,
            options: books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })),
        },
        year: { ...one, label: t('erp.filings.filters.year'), description: t('erp.deadlines.filters.yearDesc'), icon: CalendarClock, options: years.map((y) => ({ value: y, label: y })) },
        authority: {
            ...one, label: t('erp.deadlines.filters.authority'), description: t('erp.deadlines.filters.authorityDesc'), icon: Landmark,
            options: optionsFromEnum(labels(t, 'erp.deadlines.authority', DUTY_AUTHORITIES)),
        },
        standing: {
            ...one, label: t('erp.filings.filters.standing'), description: t('erp.deadlines.filters.standingDesc'), icon: CircleDot,
            options: optionsFromEnum(labels(t, 'erp.deadlines.shown', DUTY_SHOWN)),
        },
    }).filters;
}
