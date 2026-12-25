'use client';

/**
 * The filings of a company (Inflect Business P19), one view at a time:
 *
 *   Calendar     every filing of the year, its day and its one next step
 *   Decisions    whether the company owes the return and the file, and why
 *   Submissions  what was sent, the ones without an outcome first
 *   Setup        the rules an accountant approved, and who may approve
 *
 * The view, the company, the year and each view's filter live in the URL.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import {
    filingCalendarPath,
    filingUnresolvedPath,
    filingViewOf,
    type FilingCalendarWire,
    type FilingView,
    type UnresolvedAttemptsWire,
} from '@/lib/erp/filing/filing-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { CalendarView } from './CalendarView';
import { DecisionsView } from './DecisionsView';
import { FilingsStrip } from './FilingsStrip';
import { buildErpFilingFilters, ERP_FILING_FILTER_KEYS, type FilingFilterOptions } from './filter-defs';
import { SetupView } from './SetupView';
import { SubmissionsView } from './SubmissionsView';
import { filingReadReason, useFilingRefusal } from './use-filing-send';

/** What every view of the page is given. */
export interface FilingViewProps {
    bookId: string | null;
    year: string;
    today: string;
    /** An archived company takes no change. */
    archived: boolean;
    userId: string;
    calendar: FilingCalendarWire | null;
    unresolved: UnresolvedAttemptsWire | null;
    filterDefs: ReturnType<typeof buildErpFilingFilters>;
    strip: ReactNode;
    /** Why the page may be incomplete, when it may. */
    notice: ReactNode;
    /** Reads the calendar and the waiting submissions again. */
    refresh: () => void;
    /** Opens the decisions about one service. */
    decide: (service: string) => void;
}

interface Props {
    books: Array<{ id: string; code: string; entityLabel: string; archived: boolean }>;
    initialBookId: string | null;
    initialYear: string;
    years: string[];
    today: string;
    initialView: FilingView;
    serverFilters: Record<string, string>;
    calendar: FilingCalendarWire | null;
    unresolved: UnresolvedAttemptsWire | null;
    userId: string;
}

function useFilterDefs(options: FilingFilterOptions) {
    const tModules = useTranslations('modules');
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(
        () => buildErpFilingFilters((k, v) => tModules(k, v as never), (k) => tGroup(k as Parameters<typeof tGroup>[0]), options),
        [tModules, tGroup, options],
    );
}

export function FilingsClient(props: Props) {
    const { books, years, initialView, serverFilters } = props;
    const seedDefs = useFilterDefs(useMemo(() => ({ view: initialView, books, years }), [initialView, books, years]));
    const filterCtx = useFilterContext(seedDefs, [...ERP_FILING_FILTER_KEYS], { serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <FilingsInner {...props} />
        </FilterProvider>
    );
}

/** The first view leaves the URL bare. */
function writeView(view: FilingView): void {
    const url = new URL(window.location.href);
    if (view === 'calendar') url.searchParams.delete('view');
    else url.searchParams.set('view', view);
    window.history.replaceState(window.history.state, '', url.toString());
}

function FilingsInner({ books, initialBookId, initialYear, years, today, initialView, calendar, unresolved, userId }: Props) {
    const t = useTranslations('modules');
    const refusal = useFilingRefusal();
    const { tenantSlug } = useTenantContext();
    const { state, set } = useFilters();
    const [view, setView] = useState<FilingView>(initialView);
    useEffect(() => {
        const sync = () => setView(filingViewOf(new URLSearchParams(window.location.search).get('view')));
        window.addEventListener('popstate', sync);
        return () => window.removeEventListener('popstate', sync);
    }, []);
    const go = useCallback((next: FilingView) => {
        writeView(next);
        setView(next);
    }, []);
    const decide = useCallback(
        (service: string) => {
            go('decisions');
            set('service', service);
        },
        [go, set],
    );

    const bookId = state.book?.[0] ?? initialBookId;
    const year = state.year?.[0] ?? initialYear;
    const book = books.find((b) => b.id === bookId) ?? null;
    // What the server read is for the company and year it read; another one is read here.
    const seeded = bookId === initialBookId;
    const calendarRead = useTenantSWR<FilingCalendarWire>(bookId ? filingCalendarPath(bookId, year) : null, {
        fallbackData: seeded && year === initialYear && calendar ? calendar : undefined,
    });
    const waitingRead = useTenantSWR<UnresolvedAttemptsWire>(bookId ? filingUnresolvedPath(bookId) : null, {
        fallbackData: seeded && unresolved ? unresolved : undefined,
    });
    const { mutate: rereadCalendar } = calendarRead;
    const { mutate: rereadWaiting } = waitingRead;
    const refresh = useCallback(() => {
        void rereadCalendar();
        void rereadWaiting();
    }, [rereadCalendar, rereadWaiting]);
    const filterDefs = useFilterDefs(useMemo(() => ({ view, books, years }), [view, books, years]));

    const failed = calendarRead.error ?? waitingRead.error;
    const reason = failed ? filingReadReason(failed) : null;
    const notice = failed ? (
        <InlineNotice variant="error" id="erp-filings-notice">
            {reason ? refusal(reason) : t('erp.filings.loadFailed')}
        </InlineNotice>
    ) : book?.archived ? (
        <InlineNotice variant="info" id="erp-filings-notice">
            {t('erp.filings.archivedBook')}
        </InlineNotice>
    ) : waitingRead.data?.truncated && view === 'submissions' ? (
        <InlineNotice variant="warning" id="erp-filings-notice">
            {t('erp.filings.submissions.truncated')}
        </InlineNotice>
    ) : undefined;

    const viewProps: FilingViewProps = {
        bookId,
        year,
        today,
        archived: Boolean(book?.archived),
        userId,
        calendar: calendarRead.data ?? null,
        unresolved: waitingRead.data ?? null,
        filterDefs,
        strip: (
            <FilingsStrip
                tenantSlug={tenantSlug}
                rows={calendarRead.data?.rows ?? null}
                unresolved={waitingRead.data?.rows.length ?? null}
                view={view}
                onView={go}
            />
        ),
        notice,
        refresh,
        decide,
    };
    // A dialog belongs to the company it was opened for.
    if (view === 'decisions') return <DecisionsView key={bookId} {...viewProps} />;
    if (view === 'submissions') return <SubmissionsView key={bookId} {...viewProps} />;
    if (view === 'setup') return <SetupView key={bookId} {...viewProps} />;
    return <CalendarView key={bookId} {...viewProps} />;
}
