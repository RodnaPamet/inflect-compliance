'use client';

/**
 * The corporate tax of one ERP book and year (Inflect Business P19).
 *
 * One page with four views, kept in the URL beside its filters: the
 * computation, the amounts a person states, the facts of the year, and the
 * filing packets made from it. What to do next stands above them all, with
 * the one action it needs in the header.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { SkeletonCard } from '@/components/ui/skeleton';
import { Receipt2 } from '@inflect/ui/components/ui/icons/glyphs';
import { ApiClientError } from '@/lib/api-client';
import { citComputed, citEstimatePath, citStepOf, citViewOf, citYearPath, type CitEstimateWire, type CitView, type CitYearWire } from '@/lib/erp/cit/cit-ui';
import { closeMoney } from '@/lib/erp/close/close-ui';
import { defaultStatementYear, statementYears } from '@/lib/erp/statements/statements-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { FilingsNav } from '../FilingsNav';
import { CitBody } from './CitBody';
import { CitStrip } from './CitStrip';
import { CompanyModal } from './CompanyModal';
import { EntryModal } from './EntryModal';
import { FactsModal } from './FactsModal';
import { buildErpCitFilters, ERP_CIT_FILTER_KEYS, type CitFilterOptions } from './filter-defs';
import { NextStep } from './NextStep';
import { StepAction } from './StepAction';
import { useCitDialog, type CitDialog } from './use-cit-dialog';
import { useCitRefusal } from './use-cit-send';

/** What every part of the page is given once a year is read. */
export interface CitPageProps {
    tenantSlug: string;
    bookId: string;
    /** The tax year as the URL and the paths spell it. */
    year: string;
    data: CitYearWire;
    /** What December still needs, read only while the year rests on a frozen December. */
    estimate: { data: CitEstimateWire | null; failed: boolean };
    /** Today in Bulgaria. */
    today: string;
    userId: string;
    /** The server's own answer (`can.manage`): it takes a change from nobody else. */
    canManage: boolean;
    /** The currency the year's tax is in. */
    currency: string;
    money: (minor: string) => string;
    open: (dialog: CitDialog) => void;
    go: (view: CitView) => void;
    refresh: () => void;
}

interface Props {
    tenantSlug: string;
    books: Array<{ id: string; code: string; entityLabel: string }>;
    initialBookId: string | null;
    initialYear: string | null;
    initialYears: string[];
    today: string;
    userId: string;
    initialView: CitView;
    serverFilters: Record<string, string>;
    seed: CitYearWire | null;
}

function useFilterDefs(options: CitFilterOptions) {
    const tFilter = useTranslations('modules.erp.corporateTax');
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(
        () => buildErpCitFilters((k) => tFilter(k as Parameters<typeof tFilter>[0]), (k) => tGroup(k as Parameters<typeof tGroup>[0]), options),
        [tFilter, tGroup, options],
    );
}

export function CorporateTaxClient(props: Props) {
    const { books, initialYears, serverFilters } = props;
    const seedDefs = useFilterDefs(useMemo(() => ({ books, years: initialYears }), [books, initialYears]));
    const filterCtx = useFilterContext(seedDefs, [...ERP_CIT_FILTER_KEYS], { serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <CorporateTaxInner {...props} />
        </FilterProvider>
    );
}

/** The first view leaves the URL bare. */
function writeView(view: CitView): void {
    const url = new URL(window.location.href);
    if (view === 'computation') url.searchParams.delete('view');
    else url.searchParams.set('view', view);
    window.history.replaceState(window.history.state, '', url.toString());
}

/** The server's reason for a read it refused, when it gave one. */
function readRefusal(error: unknown): { reason: string | null; details: Record<string, unknown> | null } {
    const details = error instanceof ApiClientError && error.details && typeof error.details === 'object' ? (error.details as Record<string, unknown>) : null;
    return { reason: typeof details?.reason === 'string' ? details.reason : null, details };
}

function CorporateTaxInner({ tenantSlug, books, initialBookId, initialYear, initialYears, today, userId, initialView, seed }: Props) {
    const t = useTranslations('modules.erp.corporateTax');
    const locale = useLocale();
    const refusal = useCitRefusal();
    const { state } = useFilters();
    const [view, setView] = useState<CitView>(initialView);
    useEffect(() => {
        const sync = () => setView(citViewOf(new URLSearchParams(window.location.search).get('view')));
        window.addEventListener('popstate', sync);
        return () => window.removeEventListener('popstate', sync);
    }, []);
    const go = useCallback((next: CitView) => {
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
    const filterDefs = useFilterDefs(useMemo(() => ({ books, years }), [books, years]));

    // The server read the page's first book and year; any other is read here.
    const seeded = bookId === initialBookId && year === initialYear;
    const read = useTenantSWR<CitYearWire>(bookId && year ? citYearPath(bookId, year) : null, { fallbackData: seeded && seed ? seed : undefined });
    const estimate = useTenantSWR<CitEstimateWire>(bookId && year && citComputed(read.data ?? null)?.basis === 'PROVISIONAL' ? citEstimatePath(bookId, year) : null);
    const { mutate: reread } = read;
    const { mutate: rereadEstimate } = estimate;
    const refresh = useCallback(() => {
        void reread();
        void rereadEstimate();
    }, [reread, rereadEstimate]);
    const dialogs = useCitDialog(refresh);

    const data = read.data ?? null;
    const failed = bookRead.error ?? read.error;
    const step = data ? citStepOf(data) : null;
    const currency = data?.rules?.currency ?? 'EUR';
    const page: CitPageProps | null =
        data && bookId && year
            ? {
                  tenantSlug, bookId, year, data, today, userId, canManage: data.can.manage, currency, go, refresh,
                  estimate: { data: estimate.data ?? null, failed: Boolean(estimate.error) },
                  money: (minor) => closeMoney(minor, currency, locale),
                  open: dialogs.open,
              }
            : null;
    const failure = failed ? readRefusal(failed) : null;

    return (
        <EntityListPage<never>
            header={{
                back: { smart: true },
                title: t('title'),
                description: t('description'),
                actions: page && step ? <StepAction {...page} step={step} view={view} /> : undefined,
            }}
            kpis={
                <div className="space-y-default">
                    <FilingsNav tenantSlug={tenantSlug} active="corporate-tax" />
                    {page && step && <NextStep {...page} step={step} />}
                    {page && <CitStrip {...page} view={view} />}
                </div>
            }
            banner={
                failure ? (
                    <InlineNotice variant="error" id="erp-cit-notice">
                        {failure.reason ? refusal(failure.reason, failure.details) : t('loadFailed')}
                    </InlineNotice>
                ) : undefined
            }
            filters={{ defs: filterDefs }}
            body={
                page && step ? (
                    // A list, a dialog and its figures belong to the book and year they were opened for.
                    <div key={`${bookId}:${year}`} className="md:min-h-0 md:flex-1 md:overflow-y-auto">
                        <CitBody {...page} view={view} step={step} />
                    </div>
                ) : read.isLoading || bookRead.isLoading ? (
                    <SkeletonCard lines={6} />
                ) : !year ? (
                    <EmptyState icon={Receipt2} title={t('noPeriods')} description={t('noPeriodsDesc')} />
                ) : null
            }
        >
            {page && dialogs.dialog?.kind === 'facts' && <FactsModal {...page} part={dialogs.dialog.part} onClose={dialogs.close} onDone={dialogs.done} onStale={dialogs.stale} />}
            {page && dialogs.dialog?.kind === 'entry' && <EntryModal {...page} entryKind={dialogs.dialog.entryKind} onClose={dialogs.close} onDone={dialogs.done} onStale={dialogs.stale} />}
            {page && dialogs.dialog?.kind === 'company' && <CompanyModal {...page} onClose={dialogs.close} onDone={dialogs.done} onStale={dialogs.stale} />}
        </EntityListPage>
    );
}
