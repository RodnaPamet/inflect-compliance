'use client';

/**
 * Month close (Inflect Business P18), one book and one view at a time:
 *
 *   Months      every month, where it stands and its newest close
 *   Reopenings  the requests to open a closed month again
 *
 * The view, the book and each view's filter live in the URL. The strip above
 * both says whose turn it is.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import {
    closeApproverPath,
    closeMonthsOf,
    closeReopeningsPath,
    closeRunsPath,
    closeViewOf,
    type CloseApproverSettingWire,
    type CloseMonth,
    type ClosePeriod,
    type CloseReopeningRow,
    type CloseReopeningsWire,
    type CloseRights,
    type CloseRunsWire,
    type ErpCloseView,
} from '@/lib/erp/close/close-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ApproverCard } from './ApproverCard';
import { CloseStatusStrip } from './CloseStatusStrip';
import { buildErpCloseFilters, ERP_CLOSE_FILTER_KEYS, type CloseFilterOptions } from './filter-defs';
import { MonthsView } from './MonthsView';
import { ReopeningsView } from './ReopeningsView';
import { closeReadReason, useCloseRefusal } from './use-close-send';

/** What both views of the page are given. */
export interface CloseViewProps {
    bookId: string | null;
    months: readonly CloseMonth[];
    reopenings: readonly CloseReopeningRow[];
    loading: boolean;
    /** What this person may do here; an archived book takes no change. */
    rights: CloseRights;
    filterDefs: ReturnType<typeof buildErpCloseFilters>;
    strip: ReactNode;
    /** Why the page may be incomplete, when it may. */
    notice: ReactNode;
    /** Reads the months, their closes and the requests again. */
    refresh: () => void;
}

interface Props {
    books: Array<{ id: string; code: string; entityLabel: string; archived: boolean }>;
    initialBookId: string | null;
    initialView: ErpCloseView;
    serverFilters: Record<string, string>;
    periods: ClosePeriod[] | null;
    runs: CloseRunsWire | null;
    reopenings: CloseReopeningsWire | null;
    approver: CloseApproverSettingWire | null;
    rights: CloseRights;
}

function useFilterDefs(options: CloseFilterOptions) {
    const tModules = useTranslations('modules');
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(
        () => buildErpCloseFilters((k, v) => tModules(k, v as never), (k) => tGroup(k as Parameters<typeof tGroup>[0]), options),
        [tModules, tGroup, options],
    );
}

export function CloseClient(props: Props) {
    const { books, initialView, serverFilters } = props;
    const seedDefs = useFilterDefs(useMemo(() => ({ view: initialView, books }), [initialView, books]));
    const filterCtx = useFilterContext(seedDefs, [...ERP_CLOSE_FILTER_KEYS], { serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <CloseInner {...props} />
        </FilterProvider>
    );
}

/** The first view leaves the URL bare. */
function writeView(view: ErpCloseView): void {
    const url = new URL(window.location.href);
    if (view === 'months') url.searchParams.delete('view');
    else url.searchParams.set('view', view);
    window.history.replaceState(window.history.state, '', url.toString());
}

function CloseInner({ books, initialBookId, initialView, periods, runs, reopenings, approver, rights }: Props) {
    const t = useTranslations('modules');
    const refusal = useCloseRefusal();
    const { state } = useFilters();
    const [view, setView] = useState<ErpCloseView>(initialView);
    useEffect(() => {
        const sync = () => setView(closeViewOf(new URLSearchParams(window.location.search).get('view')));
        window.addEventListener('popstate', sync);
        return () => window.removeEventListener('popstate', sync);
    }, []);
    const go = useCallback((next: ErpCloseView) => {
        writeView(next);
        setView(next);
    }, []);

    const bookId = state.book?.[0] ?? initialBookId;
    const book = books.find((b) => b.id === bookId) ?? null;
    // What the server read is for the book it read; another book is read here.
    const seeded = bookId === initialBookId;
    const bookRead = useTenantSWR<{ periods: ClosePeriod[] }>(bookId ? `/erp/books/${bookId}` : null, {
        fallbackData: seeded && periods ? { periods } : undefined,
    });
    const runsRead = useTenantSWR<CloseRunsWire>(bookId ? closeRunsPath(bookId) : null, { fallbackData: seeded && runs ? runs : undefined });
    const reopeningsRead = useTenantSWR<CloseReopeningsWire>(bookId ? closeReopeningsPath(bookId) : null, {
        fallbackData: seeded && reopenings ? reopenings : undefined,
    });
    const approverRead = useTenantSWR<CloseApproverSettingWire>(bookId ? closeApproverPath(bookId) : null, {
        fallbackData: seeded && approver ? approver : undefined,
    });
    const months = useMemo(
        () => (bookRead.data && runsRead.data ? closeMonthsOf(bookRead.data.periods, runsRead.data.runs) : []),
        [bookRead.data, runsRead.data],
    );
    const { mutate: rereadBook } = bookRead;
    const { mutate: rereadRuns } = runsRead;
    const { mutate: rereadReopenings } = reopeningsRead;
    const { mutate: rereadApprover } = approverRead;
    const refresh = useCallback(() => {
        void rereadBook();
        void rereadRuns();
        void rereadReopenings();
        void rereadApprover();
    }, [rereadBook, rereadRuns, rereadReopenings, rereadApprover]);
    const filterDefs = useFilterDefs(useMemo(() => ({ view, books }), [view, books]));

    const failed = bookRead.error ?? runsRead.error ?? reopeningsRead.error;
    const reason = failed ? closeReadReason(failed) : null;
    const truncated = Boolean(view === 'months' ? runsRead.data?.truncated : reopeningsRead.data?.truncated);
    const notice = failed ? (
        <InlineNotice variant="error" id="erp-close-notice">
            {reason ? refusal(reason) : t('erp.close.loadFailed')}
        </InlineNotice>
    ) : book?.archived ? (
        <InlineNotice variant="info" id="erp-close-notice">
            {t('erp.close.archivedBook')}
        </InlineNotice>
    ) : truncated ? (
        <InlineNotice variant="warning" id="erp-close-notice">
            {t('erp.close.truncated')}
        </InlineNotice>
    ) : undefined;

    const viewProps: CloseViewProps = {
        bookId,
        months,
        reopenings: reopeningsRead.data?.reopenings ?? [],
        loading: (bookRead.isLoading && !bookRead.data) || (runsRead.isLoading && !runsRead.data) || (reopeningsRead.isLoading && !reopeningsRead.data),
        rights: {
            ...rights,
            ...(book?.archived ? { prepare: false, approve: false } : {}),
            // Not known is a second person needed, as the server would ask.
            onePersonAllowed: approverRead.data?.secondApprover === false,
        },
        filterDefs,
        strip: (
            <CloseStatusStrip
                months={months}
                reopenings={reopeningsRead.data?.reopenings ?? null}
                approver={
                    bookId && (
                        <ApproverCard
                            key={bookId}
                            setting={approverRead.data ?? null}
                            failed={Boolean(approverRead.error)}
                            archived={Boolean(book?.archived)}
                            reread={() => void rereadApprover()}
                        />
                    )
                }
                view={view}
                onView={go}
            />
        ),
        notice,
        refresh,
    };
    // A dialog belongs to the book it was opened for.
    return view === 'reopenings' ? <ReopeningsView key={bookId} {...viewProps} /> : <MonthsView key={bookId} {...viewProps} />;
}
