/**
 * Filters of the month-close page (Inflect Business P18): the book both views
 * read, then where a month stands or how a reopening was decided. All live in
 * the URL. The last two narrow what the API returned at once: a book has one
 * row per month.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen, CircleDot } from 'lucide-react';
import { CLOSE_MONTH_STATES, CLOSE_REOPENING_VARIANT, type ErpCloseView } from '@/lib/erp/close/close-ui';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export const ERP_CLOSE_FILTER_KEYS = ['book', 'state', 'status'] as const;
export const CLOSE_REOPENING_STATUSES = Object.keys(CLOSE_REOPENING_VARIANT);

export interface CloseFilterOptions {
    view: ErpCloseView;
    books: ReadonlyArray<{ id: string; code: string; entityLabel: string }>;
}

function labels(t: T, prefix: string, keys: readonly string[]): Record<string, string> {
    return Object.fromEntries(keys.map((k) => [k, t(`${prefix}.${k}`)]));
}

function closeFilterDefsInput(t: T, tGroup: TGroup, { view, books }: CloseFilterOptions) {
    const shared = {
        book: {
            label: t('erp.close.filters.book'),
            description: t('erp.close.filters.bookDesc'),
            group: tGroup('attributes'),
            icon: BookOpen,
            options: books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const;
    const own = {
        months: {
            state: {
                label: t('erp.close.filters.state'),
                description: t('erp.close.filters.stateDesc'),
                group: tGroup('attributes'),
                icon: CircleDot,
                options: optionsFromEnum(labels(t, 'erp.close.monthState', CLOSE_MONTH_STATES)),
                multiple: false,
                resetBehavior: 'clearable',
            },
        },
        reopenings: {
            status: {
                label: t('erp.close.filters.status'),
                description: t('erp.close.filters.statusDesc'),
                group: tGroup('attributes'),
                icon: CircleDot,
                options: optionsFromEnum(labels(t, 'erp.close.reopeningStatus', CLOSE_REOPENING_STATUSES)),
                multiple: false,
                resetBehavior: 'clearable',
            },
        },
    } as const;
    return { ...shared, ...own[view] };
}

export function buildErpCloseFilters(t: T, tGroup: TGroup, options: CloseFilterOptions) {
    return createTypedFilterDefs()(closeFilterDefsInput(t, tGroup, options)).filters;
}
