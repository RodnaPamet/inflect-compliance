/**
 * Filters of the filings page (Inflect Business P19): the company every view
 * reads, the year of the calendar and the rules, and what each list narrows
 * by. All live in the URL. The views that narrow by a status each have their
 * own key, so a value of one never empties another.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen, CalendarClock, CircleDot, FileText } from 'lucide-react';
import { ERP_ATTEMPT_STATUSES, ERP_PACKET_SERVICES } from '@/lib/erp/filing/contract';
import { CALENDAR_SERVICES, CALENDAR_STANDINGS, SCOPE_STATUS_VARIANT, type FilingView } from '@/lib/erp/filing/filing-ui';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export const ERP_FILING_FILTER_KEYS = ['book', 'year', 'service', 'standing', 'decision', 'status'] as const;
export const FILING_SCOPE_STATUSES = Object.keys(SCOPE_STATUS_VARIANT);

export interface FilingFilterOptions {
    view: FilingView;
    books: ReadonlyArray<{ id: string; code: string; entityLabel: string }>;
    years: readonly string[];
}

function labels(t: T, prefix: string, keys: readonly string[]): Record<string, string> {
    return Object.fromEntries(keys.map((k) => [k, t(`${prefix}.${k}`)]));
}

function filingFilterDefsInput(t: T, tGroup: TGroup, { view, books, years }: FilingFilterOptions) {
    const one = { group: tGroup('attributes'), multiple: false, resetBehavior: 'clearable' } as const;
    const book = {
        book: {
            ...one,
            label: t('erp.filings.filters.book'),
            description: t('erp.filings.filters.bookDesc'),
            icon: BookOpen,
            options: books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })),
        },
    } as const;
    const year = {
        year: {
            ...one,
            label: t('erp.filings.filters.year'),
            description: t('erp.filings.filters.yearDesc'),
            icon: CalendarClock,
            options: years.map((y) => ({ value: y, label: y })),
        },
    } as const;
    const service = {
        service: {
            ...one,
            label: t('erp.filings.filters.service'),
            description: t('erp.filings.filters.serviceDesc'),
            icon: FileText,
            options: optionsFromEnum(labels(t, 'erp.filings.service', view === 'calendar' ? CALENDAR_SERVICES : ERP_PACKET_SERVICES)),
        },
    } as const;
    const stand = (key: string, prefix: string, keys: readonly string[]) => ({
        ...one,
        label: t(`erp.filings.filters.${key}`),
        description: t(`erp.filings.filters.${key}Desc`),
        icon: CircleDot,
        options: optionsFromEnum(labels(t, prefix, keys)),
    });
    const own = {
        calendar: { ...year, ...service, standing: stand('standing', 'erp.filings.standing', CALENDAR_STANDINGS) },
        decisions: { ...service, decision: stand('decision', 'erp.filings.scopeStatus', FILING_SCOPE_STATUSES) },
        submissions: { ...service, status: stand('status', 'erp.filings.attemptStatus', ERP_ATTEMPT_STATUSES) },
        setup: { ...year },
    } as const;
    return { ...book, ...own[view] };
}

export function buildErpFilingFilters(t: T, tGroup: TGroup, options: FilingFilterOptions) {
    return createTypedFilterDefs()(filingFilterDefsInput(t, tGroup, options)).filters;
}
