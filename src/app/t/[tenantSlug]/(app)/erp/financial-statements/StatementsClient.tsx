'use client';

/**
 * The financial statements of one ERP book and year (Inflect Business P18.3).
 *
 * One page with four views, kept in the URL beside its filters: the
 * statements prepared for the year, the reporting profile, the figures filed
 * for the year before, and the line each account belongs to. All four are
 * read whatever the view, because the strip above them says what still
 * stands between the year and its statements.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import {
    defaultStatementYear,
    statementComparativesPath,
    statementMappingsPath,
    statementProfilesPath,
    statementSetsPath,
    statementViewOf,
    statementYears,
    type ComparativesWire,
    type ErpStatementView,
    type MappingsWire,
    type ProfilesWire,
    type StatementSetsWire,
} from '@/lib/erp/statements/statements-ui';
import { ComparativesView } from './ComparativesView';
import { buildErpStatementFilters, ERP_STATEMENT_FILTER_KEYS, type StatementFilterOptions } from './filter-defs';
import { MappingsView } from './MappingsView';
import { ProfilesView } from './ProfilesView';
import { ReadinessStrip } from './ReadinessStrip';
import { SetsView } from './SetsView';

export interface StatementScope {
    bookId: string;
    /** The year the statements are for. */
    year: string;
}

export interface StatementReads {
    sets: StatementSetsWire | null;
    profiles: ProfilesWire | null;
    /** The figures filed for the year before the one on screen. */
    comparatives: ComparativesWire | null;
    mappings: MappingsWire | null;
}

/** What every view of the page is given. */
export interface StatementViewProps extends StatementReads {
    /** The book and year on screen; null while the workspace has none. */
    scope: StatementScope | null;
    today: string;
    loading: boolean;
    filterDefs: ReturnType<typeof buildErpStatementFilters>;
    strip: ReactNode;
    /** Why something cannot be read, when it cannot. */
    notice: ReactNode;
    /** Reads the year again. */
    refresh: () => void;
    /** Opens another view of the page. */
    go: (view: ErpStatementView) => void;
}

interface Props {
    books: Array<{ id: string; code: string; entityLabel: string }>;
    initialBookId: string | null;
    initialYear: string | null;
    initialYears: string[];
    today: string;
    initialView: ErpStatementView;
    serverFilters: Record<string, string>;
    seeds: StatementReads;
}

function useFilterDefs(options: StatementFilterOptions) {
    const tFilter = useTranslations('modules.erp.financialStatements');
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(
        () => buildErpStatementFilters((k, v) => tFilter(k as Parameters<typeof tFilter>[0], v as never), (k) => tGroup(k as Parameters<typeof tGroup>[0]), options),
        [tFilter, tGroup, options],
    );
}

export function StatementsClient(props: Props) {
    const { books, initialYears, initialView, serverFilters } = props;
    const seedDefs = useFilterDefs(useMemo(() => ({ view: initialView, books, years: initialYears }), [initialView, books, initialYears]));
    const filterCtx = useFilterContext(seedDefs, [...ERP_STATEMENT_FILTER_KEYS], { serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <StatementsInner {...props} />
        </FilterProvider>
    );
}

/** The first view leaves the URL bare. */
function writeView(view: ErpStatementView): void {
    const url = new URL(window.location.href);
    if (view === 'statements') url.searchParams.delete('view');
    else url.searchParams.set('view', view);
    window.history.replaceState(window.history.state, '', url.toString());
}

function StatementsInner({ books, initialBookId, initialYear, initialYears, today, initialView, seeds }: Props) {
    const t = useTranslations('modules.erp.financialStatements');
    const { state } = useFilters();
    const [view, setView] = useState<ErpStatementView>(initialView);
    useEffect(() => {
        const sync = () => setView(statementViewOf(new URLSearchParams(window.location.search).get('view')));
        window.addEventListener('popstate', sync);
        return () => window.removeEventListener('popstate', sync);
    }, []);
    const go = useCallback((next: ErpStatementView) => {
        writeView(next);
        setView(next);
    }, []);

    const bookId = state.book?.[0] ?? initialBookId;
    const bookRead = useTenantSWR<{ periods: Array<{ periodCode: string }> }>(bookId && bookId !== initialBookId ? `/erp/books/${bookId}` : null);
    const years = useMemo(
        () => (bookId === initialBookId ? initialYears : statementYears((bookRead.data?.periods ?? []).map((p) => p.periodCode))),
        [bookId, initialBookId, initialYears, bookRead.data],
    );
    const year = years.find((y) => y === state.year?.[0]) ?? defaultStatementYear(years, today);
    const scope = useMemo<StatementScope | null>(() => (bookId && year ? { bookId, year } : null), [bookId, year]);
    const filterDefs = useFilterDefs(useMemo(() => ({ view, books, years }), [view, books, years]));

    // The server read the page's first book and year; any other is read here.
    const seeded = bookId === initialBookId && year === initialYear;
    const seed = <T,>(data: T | null): { fallbackData: T | undefined } => ({ fallbackData: seeded && data ? data : undefined });
    const sets = useTenantSWR<StatementSetsWire>(scope ? statementSetsPath(scope.bookId, scope.year) : null, seed(seeds.sets));
    const profiles = useTenantSWR<ProfilesWire>(scope ? statementProfilesPath(scope.bookId, scope.year) : null, seed(seeds.profiles));
    const comparatives = useTenantSWR<ComparativesWire>(
        scope ? statementComparativesPath(scope.bookId, String(Number(scope.year) - 1)) : null,
        seed(seeds.comparatives),
    );
    const mappings = useTenantSWR<MappingsWire>(scope ? statementMappingsPath(scope.bookId) : null, seed(seeds.mappings));

    const { mutate: rereadSets } = sets;
    const { mutate: rereadProfiles } = profiles;
    const { mutate: rereadComparatives } = comparatives;
    const { mutate: rereadMappings } = mappings;
    const refresh = useCallback(() => {
        void rereadSets();
        void rereadProfiles();
        void rereadComparatives();
        void rereadMappings();
    }, [rereadSets, rereadProfiles, rereadComparatives, rereadMappings]);

    const reads: StatementReads = {
        sets: sets.data ?? null,
        profiles: profiles.data ?? null,
        comparatives: comparatives.data ?? null,
        mappings: mappings.data ?? null,
    };
    const failed = bookRead.error ?? sets.error ?? profiles.error ?? comparatives.error ?? mappings.error;
    const viewProps: StatementViewProps = {
        ...reads,
        scope,
        today,
        loading: sets.isLoading || profiles.isLoading || comparatives.isLoading || mappings.isLoading,
        filterDefs,
        strip: <ReadinessStrip {...reads} year={scope?.year ?? null} view={view} onView={go} />,
        notice: failed ? (
            <InlineNotice variant="error" id="erp-statements-notice">
                {t('loadFailed')}
            </InlineNotice>
        ) : undefined,
        refresh,
        go,
    };
    // A dialog belongs to the book and year it was opened for.
    const key = `${bookId}:${year}`;
    if (view === 'profile') return <ProfilesView key={key} {...viewProps} />;
    if (view === 'prior') return <ComparativesView key={key} {...viewProps} />;
    if (view === 'mappings') return <MappingsView key={key} {...viewProps} />;
    return <SetsView key={key} {...viewProps} />;
}
