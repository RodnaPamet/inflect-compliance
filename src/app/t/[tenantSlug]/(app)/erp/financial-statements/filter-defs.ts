/**
 * The filters of the financial-statement page (Inflect Business P18.3): the
 * book and the year decide what the server reads, so both live in the URL;
 * provisional or final narrows the list on screen.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen, CalendarClock, CircleDot } from 'lucide-react';
import { STATEMENT_BASES_UI, type ErpStatementView } from '@/lib/erp/statements/statements-ui';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export const ERP_STATEMENT_FILTER_KEYS = ['book', 'year', 'basis'] as const;

export interface StatementFilterOptions {
    view: ErpStatementView;
    books: ReadonlyArray<{ id: string; code: string; entityLabel: string }>;
    years: readonly string[];
}

function statementFilterInput(t: T, tGroup: TGroup, { view, books, years }: StatementFilterOptions) {
    const shared = {
        book: {
            label: t('filters.book'),
            description: t('filters.bookDesc'),
            group: tGroup('attributes'),
            icon: BookOpen,
            options: books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })),
            multiple: false,
            resetBehavior: 'clearable',
        },
        year: {
            label: t('filters.year'),
            description: t('filters.yearDesc'),
            group: tGroup('attributes'),
            icon: CalendarClock,
            options: years.map((y) => ({ value: y, label: y })),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const;
    if (view !== 'statements') return shared;
    return {
        ...shared,
        basis: {
            label: t('filters.basis'),
            description: t('filters.basisDesc'),
            group: tGroup('attributes'),
            icon: CircleDot,
            options: optionsFromEnum(Object.fromEntries(STATEMENT_BASES_UI.map((b) => [b, t(`basis.${b}`)]))),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const;
}

export function buildErpStatementFilters(t: T, tGroup: TGroup, options: StatementFilterOptions) {
    return createTypedFilterDefs()(statementFilterInput(t, tGroup, options)).filters;
}
