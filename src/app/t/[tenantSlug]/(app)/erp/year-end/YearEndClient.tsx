'use client';

/**
 * The end of one tax year (Inflect Business P35): five steps in the order
 * they are done, each with where it stands and the one thing to do next. The
 * tax return and the published statements have pages of their own, so those
 * two steps lead there.
 */
import { useCallback, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { SkeletonCard } from '@/components/ui/skeleton';
import { CalendarCheck } from 'lucide-react';
import { closeMoney } from '@/lib/erp/close/close-ui';
import { defaultStatementYear, statementYears } from '@/lib/erp/statements/statements-ui';
import { yearEndPath, yearEndStandings, type YearEndStanding, type YearEndStep, type YearEndWire } from '@/lib/erp/year-end/year-end-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ActivitySection } from './ActivitySection';
import { buildErpYearEndFilters, ERP_YEAR_END_FILTER_KEYS, type YearEndFilterOptions } from './filter-defs';
import { InventorySection } from './InventorySection';
import { OwnerDecisionSection } from './OwnerDecisionSection';
import { PublishSection } from './PublishSection';
import { ReturnSection } from './ReturnSection';
import { StepsStrip } from './StepsStrip';
import { YearEndDialogs, type YearEndDialog } from './YearEndDialogs';

/** What every step of the page is given once a year is read. */
export interface YearEndPageProps {
    tenantSlug: string;
    bookId: string;
    /** The year as the URL and the paths spell it. */
    year: string;
    data: YearEndWire;
    standings: Readonly<Record<YearEndStep, YearEndStanding>>;
    /** Today in Bulgaria. */
    today: string;
    money: (minor: string) => string;
    open: (dialog: YearEndDialog) => void;
    refresh: () => void;
}

interface Props {
    tenantSlug: string;
    books: Array<{ id: string; code: string; entityLabel: string }>;
    initialBookId: string | null;
    initialYear: string | null;
    initialYears: string[];
    today: string;
    serverFilters: Record<string, string>;
    seed: YearEndWire | null;
}

function useFilterDefs(options: YearEndFilterOptions) {
    const tFilter = useTranslations('modules.erp.yearEnd');
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(
        () => buildErpYearEndFilters((k) => tFilter(k as Parameters<typeof tFilter>[0]), (k) => tGroup(k as Parameters<typeof tGroup>[0]), options),
        [tFilter, tGroup, options],
    );
}

export function YearEndClient(props: Props) {
    const { books, initialYears, serverFilters } = props;
    const seedDefs = useFilterDefs(useMemo(() => ({ books, years: initialYears }), [books, initialYears]));
    const filterCtx = useFilterContext(seedDefs, [...ERP_YEAR_END_FILTER_KEYS], { serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <YearEndInner {...props} />
        </FilterProvider>
    );
}

function YearEndInner({ tenantSlug, books, initialBookId, initialYear, initialYears, today, seed }: Props) {
    const t = useTranslations('modules.erp.yearEnd');
    const locale = useLocale();
    const toast = useToast();
    const { state } = useFilters();
    const [dialog, setDialog] = useState<YearEndDialog | null>(null);

    const bookId = state.book?.[0] ?? initialBookId;
    const bookRead = useTenantSWR<{ periods: Array<{ periodCode: string }> }>(bookId && bookId !== initialBookId ? `/erp/books/${bookId}` : null);
    const years = useMemo(
        () => (bookId === initialBookId ? initialYears : statementYears((bookRead.data?.periods ?? []).map((p) => p.periodCode))),
        [bookId, initialBookId, initialYears, bookRead.data],
    );
    const year = years.find((y) => y === state.year?.[0]) ?? defaultStatementYear(years, today);
    const filterDefs = useFilterDefs(useMemo(() => ({ books, years }), [books, years]));

    // The server read the page's first book and year; any other is read here.
    const seeded = bookId === initialBookId && year === initialYear;
    const read = useTenantSWR<YearEndWire>(bookId && year ? yearEndPath(bookId, year) : null, { fallbackData: seeded && seed ? seed : undefined });
    const { mutate } = read;
    const refresh = useCallback(() => void mutate(), [mutate]);
    const end = useCallback(
        (say: () => void) => {
            setDialog(null);
            say();
            refresh();
        },
        [refresh],
    );

    const data = read.data ?? null;
    const page: YearEndPageProps | null =
        data && bookId && year
            ? { tenantSlug, bookId, year, data, standings: yearEndStandings(data), today, money: (minor) => closeMoney(minor, data.ownerDecision.result?.currency ?? 'EUR', locale), open: setDialog, refresh }
            : null;

    return (
        <EntityListPage<never>
            header={{ back: { smart: true }, title: t('title'), description: t('description') }}
            kpis={page ? <StepsStrip {...page} /> : undefined}
            banner={
                bookRead.error || read.error ? (
                    <InlineNotice variant="error" id="erp-year-end-notice">
                        {t('loadFailed')}
                    </InlineNotice>
                ) : data?.rehearsal ? (
                    <InlineNotice variant="warning" id="erp-year-end-rehearsal">
                        {t('rehearsal')}
                    </InlineNotice>
                ) : undefined
            }
            filters={{ defs: filterDefs }}
            body={
                page ? (
                    // A dialog and its figures belong to the book and year they were opened for.
                    <div key={`${bookId}:${year}`} className="space-y-section md:min-h-0 md:flex-1 md:overflow-y-auto">
                        <InventorySection {...page} />
                        <ActivitySection {...page} />
                        <ReturnSection {...page} />
                        <OwnerDecisionSection {...page} />
                        <PublishSection {...page} />
                    </div>
                ) : read.isLoading || bookRead.isLoading ? (
                    <SkeletonCard lines={6} />
                ) : !year ? (
                    <EmptyState icon={CalendarCheck} title={t('noPeriods')} description={t('noPeriodsDesc')} />
                ) : null
            }
        >
            {page && dialog && (
                <YearEndDialogs
                    {...page}
                    dialog={dialog}
                    onClose={() => setDialog(null)}
                    onDone={(message) => end(() => toast.success(message))}
                    onStale={() => end(() => toast.error(t('stale')))}
                    onReread={refresh}
                />
            )}
        </EntityListPage>
    );
}
