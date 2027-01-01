'use client';

/**
 * Trying ERP out before it takes over (Inflect Business P27.2), one book and
 * one view at a time:
 *
 *   Trial months   one month kept in both systems, in a rehearsal workspace
 *   Certificates   the finished trial months the company's workspace has taken
 *   Exercises      what was tried on purpose, and whether it was confirmed
 *
 * The view and the book live in the URL.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ToggleGroup } from '@/components/ui/toggle-group';
import {
    certificatesPath, drillsRead, PARALLEL_VIEWS, parallelRunsRead, parallelViewOf, REHEARSAL_PATH,
    type CertificatesWire, type DrillsWire, type ParallelRunsWire, type ParallelView, type RehearsalWire,
} from '@/lib/erp/cutover/parallel-ui';
import { ERP_LEDGER_PAGE_SIZE } from '@/lib/erp/ledger-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { CertificatesView } from './CertificatesView';
import { ExercisesView } from './ExercisesView';
import { buildErpParallelFilters, ERP_PARALLEL_FILTER_KEYS, type ParallelBook } from './filter-defs';
import { RehearsalCard } from './RehearsalCard';
import { TrialMonthsView } from './TrialMonthsView';
import { parallelReadReason, useParallelRefusal } from './use-parallel-send';

/** What every view of the page is given. */
export interface ParallelViewProps {
    bookId: string | null;
    /** Null until it is known: nothing is said about the workspace before. */
    rehearsal: boolean | null;
    /** An archived book takes no change. */
    archived: boolean;
    userId: string | null;
    loading: boolean;
    filterDefs: ReturnType<typeof buildErpParallelFilters>;
    strip: ReactNode;
    notice: ReactNode;
    refresh: () => void;
}

interface Props {
    books: ParallelBook[];
    initialBookId: string | null;
    initialView: ParallelView;
    serverFilters: Record<string, string>;
    rehearsal: RehearsalWire;
    /** The months the book has, `2026-10`. */
    months: string[] | null;
    runs: ParallelRunsWire | null;
    certificates: CertificatesWire | null;
    drills: DrillsWire | null;
    userId: string | null;
}

function useFilterDefs(books: readonly ParallelBook[]) {
    const tModules = useTranslations('modules');
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(
        () => buildErpParallelFilters((k, v) => tModules(k, v as never), (k) => tGroup(k as Parameters<typeof tGroup>[0]), books),
        [tModules, tGroup, books],
    );
}

export function ParallelClient(props: Props) {
    const defs = useFilterDefs(props.books);
    const filterCtx = useFilterContext(defs, [...ERP_PARALLEL_FILTER_KEYS], { serverFilters: props.serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <ParallelInner {...props} filterDefs={defs} />
        </FilterProvider>
    );
}

/** The first view leaves the URL bare. */
function writeView(view: ParallelView): void {
    const url = new URL(window.location.href);
    if (view === 'months') url.searchParams.delete('view');
    else url.searchParams.set('view', view);
    window.history.replaceState(window.history.state, '', url.toString());
}

function ParallelInner({
    books, initialBookId, initialView, rehearsal, months, runs, certificates, drills, userId, filterDefs,
}: Props & { filterDefs: ReturnType<typeof buildErpParallelFilters> }) {
    const t = useTranslations('modules');
    const refusal = useParallelRefusal();
    const { state } = useFilters();
    const [view, setView] = useState<ParallelView>(initialView);
    useEffect(() => {
        const sync = () => setView(parallelViewOf(new URLSearchParams(window.location.search).get('view')));
        window.addEventListener('popstate', sync);
        return () => window.removeEventListener('popstate', sync);
    }, []);
    const go = useCallback((next: ParallelView) => {
        writeView(next);
        setView(next);
    }, []);

    const bookId = state.book?.[0] ?? initialBookId;
    const book = books.find((b) => b.id === bookId) ?? null;
    // What the server read is for the book it read; another book is read here.
    const seeded = bookId === initialBookId;
    const rehearsalRead = useTenantSWR<RehearsalWire>(REHEARSAL_PATH, { fallbackData: rehearsal });
    const bookRead = useTenantSWR<{ periods: Array<{ periodCode: string }> }>(bookId ? `/erp/books/${bookId}` : null, {
        fallbackData: seeded && months ? { periods: months.map((periodCode) => ({ periodCode })) } : undefined,
    });
    const runsRead = useTenantSWR<ParallelRunsWire>(bookId ? parallelRunsRead(bookId) : null, { fallbackData: seeded && runs ? runs : undefined });
    const certificatesRead = useTenantSWR<CertificatesWire>(bookId ? certificatesPath(bookId) : null, { fallbackData: seeded && certificates ? certificates : undefined });
    const drillsReadNow = useTenantSWR<DrillsWire>(bookId ? drillsRead(bookId) : null, { fallbackData: seeded && drills ? drills : undefined });
    const read = view === 'months' ? runsRead : view === 'certificates' ? certificatesRead : drillsReadNow;

    const { mutate: rereadRehearsal } = rehearsalRead;
    const { mutate: rereadRuns } = runsRead;
    const { mutate: rereadCertificates } = certificatesRead;
    const { mutate: rereadDrills } = drillsReadNow;
    const refresh = useCallback(() => {
        void rereadRehearsal();
        void rereadRuns();
        void rereadCertificates();
        void rereadDrills();
    }, [rereadRehearsal, rereadRuns, rereadCertificates, rereadDrills]);

    const reason = read.error ? parallelReadReason(read.error) : null;
    const rows = view === 'months' ? runsRead.data?.runs.length : view === 'exercises' ? drillsReadNow.data?.drills.length : 0;
    const notice = read.error ? (
        <InlineNotice variant="error" id="erp-parallel-notice">
            {reason ? refusal(reason) : t('erp.parallel.loadFailed')}
        </InlineNotice>
    ) : book?.archived ? (
        <InlineNotice variant="info" id="erp-parallel-notice">
            {t('erp.parallel.archivedBook')}
        </InlineNotice>
    ) : (rows ?? 0) >= ERP_LEDGER_PAGE_SIZE ? (
        <InlineNotice variant="warning" id="erp-parallel-notice">
            {t('erp.parallel.truncated')}
        </InlineNotice>
    ) : undefined;

    const viewProps: ParallelViewProps = {
        bookId,
        rehearsal: rehearsalRead.data?.rehearsal ?? null,
        archived: Boolean(book?.archived),
        userId,
        loading: read.isLoading && !read.data,
        filterDefs,
        strip: (
            <div className="space-y-default">
                {view === 'months' && rehearsalRead.data && <RehearsalCard state={rehearsalRead.data} hasBooks={books.length > 0} refresh={refresh} />}
                <ToggleGroup
                    size="sm"
                    ariaLabel={t('erp.parallel.view.label')}
                    selected={view}
                    selectAction={(value) => go(parallelViewOf(value))}
                    options={PARALLEL_VIEWS.map((value) => ({ value, id: `erp-parallel-view-${value}`, label: t(`erp.parallel.view.${value}`) }))}
                />
            </div>
        ),
        notice,
        refresh,
    };
    // A dialog belongs to the book it was opened for.
    if (view === 'certificates') return <CertificatesView key={bookId} {...viewProps} data={certificatesRead.data ?? null} />;
    if (view === 'exercises') return <ExercisesView key={bookId} {...viewProps} data={drillsReadNow.data ?? null} />;
    return <TrialMonthsView key={bookId} {...viewProps} data={runsRead.data ?? null} months={bookRead.data?.periods.map((p) => p.periodCode) ?? []} />;
}
