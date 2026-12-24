'use client';

/**
 * VAT and VIES returns (Inflect Business P17), one view at a time over one
 * book and month:
 *
 *   Documents  every sale and purchase of the month and how it is reported
 *   Decisions  the entries those decisions made, and what waits for a second
 *              person
 *   Returns    the packages made from them, each on its own page
 *   Setup      the rules and their review, the person named in the files, the
 *              yearly coefficient
 *
 * The view, the book, the month and each view's filter live in the URL. The
 * month's status strip stands above every view.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import {
    defaultTaxPeriod,
    taxRulesPath,
    taxSourcesPath,
    taxViewOf,
    type ErpTaxView,
    type TaxRulesWire,
    type TaxSourcesWire,
} from '@/lib/erp/tax-ui';
import { DecisionsView } from './DecisionsView';
import { DocumentsView } from './DocumentsView';
import { buildErpTaxFilters, ERP_TAX_FILTER_KEYS, type TaxFilterOptions } from './filter-defs';
import { ReturnsView } from './ReturnsView';
import { SetupView } from './SetupView';
import { TaxStatusStrip } from './TaxStatusStrip';
import { taxReadReason, useTaxRefusal } from './use-tax-send';

export interface TaxScope {
    bookId: string;
    periodCode: string;
}

/** What every view of the page is given. */
export interface TaxViewProps {
    /** The book and month on screen; null while the workspace has none. */
    scope: TaxScope | null;
    /** The book's months, newest last. */
    periods: readonly string[];
    today: string;
    filterDefs: ReturnType<typeof buildErpTaxFilters>;
    strip: ReactNode;
    /** Why the month cannot be read, when it cannot. */
    notice: ReactNode;
    rules: TaxRulesWire | null;
    sources: TaxSourcesWire | null;
    sourcesLoading: boolean;
    /** Reads the month's documents and rules again. */
    refresh: () => void;
}

interface Seed<T> {
    path: string | null;
    data: T | null;
}
interface Props {
    books: Array<{ id: string; code: string; entityLabel: string }>;
    initialBookId: string | null;
    initialPeriods: string[];
    today: string;
    initialView: ErpTaxView;
    serverFilters: Record<string, string>;
    rules: Seed<TaxRulesWire>;
    sources: Seed<TaxSourcesWire>;
    /** The person's details may be read only by those who prepare returns. */
    readsFiler: boolean;
}

function useFilterDefs(options: TaxFilterOptions) {
    const tModules = useTranslations('modules');
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(
        () => buildErpTaxFilters((k, v) => tModules(k, v as never), (k) => tGroup(k as Parameters<typeof tGroup>[0]), options),
        [tModules, tGroup, options],
    );
}

export function TaxClient(props: Props) {
    const { books, initialPeriods, initialView, serverFilters } = props;
    const seedDefs = useFilterDefs(useMemo(() => ({ view: initialView, books, periods: initialPeriods }), [initialView, books, initialPeriods]));
    const filterCtx = useFilterContext(seedDefs, [...ERP_TAX_FILTER_KEYS], { serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <TaxInner {...props} />
        </FilterProvider>
    );
}

/** The first view leaves the URL bare. */
function writeView(view: ErpTaxView): void {
    const url = new URL(window.location.href);
    if (view === 'documents') url.searchParams.delete('view');
    else url.searchParams.set('view', view);
    window.history.replaceState(window.history.state, '', url.toString());
}

function TaxInner({ books, initialBookId, initialPeriods, today, initialView, rules: rulesSeed, sources: sourcesSeed, readsFiler }: Props) {
    const t = useTranslations('modules');
    const refusal = useTaxRefusal();
    const { state } = useFilters();
    const [view, setView] = useState<ErpTaxView>(initialView);
    useEffect(() => {
        const sync = () => setView(taxViewOf(new URLSearchParams(window.location.search).get('view')));
        window.addEventListener('popstate', sync);
        return () => window.removeEventListener('popstate', sync);
    }, []);
    const go = useCallback((next: ErpTaxView) => {
        writeView(next);
        setView(next);
    }, []);

    const bookId = state.book?.[0] ?? initialBookId;
    const bookRead = useTenantSWR<{ periods: Array<{ periodCode: string }> }>(bookId ? `/erp/books/${bookId}` : null, {
        fallbackData: bookId === initialBookId ? { periods: initialPeriods.map((periodCode) => ({ periodCode })) } : undefined,
    });
    const periods = useMemo(() => (bookRead.data?.periods ?? []).map((p) => p.periodCode).sort(), [bookRead.data]);
    const askedPeriod = state.period?.[0];
    const periodCode = askedPeriod && periods.includes(askedPeriod) ? askedPeriod : defaultTaxPeriod(periods, today);
    const scope = useMemo<TaxScope | null>(() => (bookId && periodCode ? { bookId, periodCode } : null), [bookId, periodCode]);
    const filterDefs = useFilterDefs(useMemo(() => ({ view, books, periods }), [view, books, periods]));

    const rulesPath = scope ? taxRulesPath(scope.bookId, scope.periodCode) : null;
    const sourcesPath = scope ? taxSourcesPath(scope.bookId, scope.periodCode) : null;
    const rulesRead = useTenantSWR<TaxRulesWire>(rulesPath, {
        fallbackData: rulesPath !== null && rulesPath === rulesSeed.path && rulesSeed.data ? rulesSeed.data : undefined,
    });
    const sourcesRead = useTenantSWR<TaxSourcesWire>(sourcesPath, {
        fallbackData: sourcesPath !== null && sourcesPath === sourcesSeed.path && sourcesSeed.data ? sourcesSeed.data : undefined,
    });
    const { mutate: rereadRules } = rulesRead;
    const { mutate: rereadSources } = sourcesRead;
    const refresh = useCallback(() => {
        void rereadRules();
        void rereadSources();
    }, [rereadRules, rereadSources]);

    const failed = rulesRead.error ?? sourcesRead.error;
    const reason = failed ? taxReadReason(failed) : null;
    const viewProps: TaxViewProps = {
        scope,
        periods,
        today,
        filterDefs,
        strip: <TaxStatusStrip rules={rulesRead.data ?? null} counts={sourcesRead.data?.counts ?? null} view={view} onView={go} />,
        notice: failed ? (
            <InlineNotice variant={reason ? 'warning' : 'error'} id="erp-tax-notice">
                {reason ? refusal(reason) : t('erp.tax.loadFailed')}
            </InlineNotice>
        ) : undefined,
        rules: rulesRead.data ?? null,
        sources: sourcesRead.data ?? null,
        sourcesLoading: sourcesRead.isLoading,
        refresh,
    };
    // A dialog or a page of rows belongs to the month it was opened for.
    const key = `${bookId}:${periodCode}`;
    if (view === 'decisions') return <DecisionsView key={key} {...viewProps} />;
    if (view === 'returns') return <ReturnsView key={key} {...viewProps} />;
    if (view === 'setup') return <SetupView key={key} {...viewProps} readsFiler={readsFiler} />;
    return <DocumentsView key={key} {...viewProps} />;
}
