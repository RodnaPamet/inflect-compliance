/**
 * The filters of the SAF-T page (Inflect Business P19): the book every view
 * reads, the month or year of the file, and on the two lists whether a row is
 * set yet. The server answers that one for customers and suppliers; for the
 * codes it narrows the rows on screen.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen, CalendarClock, CircleDot } from 'lucide-react';
import { SAFT_ROW_STATES, type SaftView } from '@/lib/erp/saft/saft-ui';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export const ERP_SAFT_FILTER_KEYS = ['book', 'period', 'codeState', 'partyState'] as const;

export interface SaftFilterOptions {
    view: SaftView;
    books: ReadonlyArray<{ id: string; code: string; entityLabel: string }>;
    periods: readonly string[];
}

function saftFilterInput(t: T, tGroup: TGroup, { view, books, periods }: SaftFilterOptions) {
    const book = {
        book: {
            label: t('filters.book'),
            description: t('filters.bookDesc'),
            group: tGroup('attributes'),
            icon: BookOpen,
            options: books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const;
    const stateOf = (states: readonly string[]) =>
        ({
            label: t('filters.state'),
            description: t('filters.stateDesc'),
            group: tGroup('attributes'),
            icon: CircleDot,
            options: optionsFromEnum(Object.fromEntries(states.map((s) => [s, t(`rowState.${s}`)]))),
            multiple: false,
            resetBehavior: 'clearable',
        }) as const;
    const own = {
        file: {
            period: {
                label: t('filters.period'),
                description: t('filters.periodDesc'),
                group: tGroup('attributes'),
                icon: CalendarClock,
                options: periods.map((p) => ({ value: p, label: p.length === 4 ? t('period.year', { year: p }) : p })),
                multiple: false,
                resetBehavior: 'clearable',
            },
        },
        company: {},
        parties: { partyState: stateOf(['MISSING', 'SET']) },
        codes: { codeState: stateOf(SAFT_ROW_STATES) },
    } as const;
    return { ...book, ...own[view] };
}

export function buildErpSaftFilters(t: T, tGroup: TGroup, options: SaftFilterOptions) {
    return createTypedFilterDefs()(saftFilterInput(t, tGroup, options)).filters;
}
