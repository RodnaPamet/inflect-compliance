'use client';

/**
 * The SAF-T file of one ERP book (Inflect Business P19): four views under one
 * strip. The file of a month or a year with what it still lacks, the
 * company's own details, the details of its customers and suppliers, and the
 * codes that stand for ours. Where a person is stays in the URL beside the
 * filters, so a link to what is missing opens the right list.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { defaultSaftPeriod, saftPeriods, saftPlaceOf, saftPlaceParams, saftViewOf, SAFT_VIEWS, type SaftPlace } from '@/lib/erp/saft/saft-ui';
import { FilingsNav } from '../FilingsNav';
import { CodesView } from './CodesView';
import { CompanyView } from './CompanyView';
import { FileView } from './FileView';
import { buildErpSaftFilters, ERP_SAFT_FILTER_KEYS, type SaftFilterOptions } from './filter-defs';
import { PartiesView } from './PartiesView';

/** What every view of the page is given. */
export interface SaftViewProps {
    tenantSlug: string;
    /** Null while the workspace has no book. */
    bookId: string | null;
    filterDefs: ReturnType<typeof buildErpSaftFilters>;
    header: { title: string; back: { smart: true } };
    strip: ReactNode;
    /** What stands in place of a view while there is no book. */
    noBook: ReactNode;
}

interface Props {
    tenantSlug: string;
    books: Array<{ id: string; code: string; entityLabel: string }>;
    initialBookId: string | null;
    initialPeriods: string[];
    today: string;
    initialPlace: SaftPlace;
    serverFilters: Record<string, string>;
}

function useFilterDefs(options: SaftFilterOptions) {
    const tFilter = useTranslations('modules.erp.saft');
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(
        () => buildErpSaftFilters((k, v) => tFilter(k as Parameters<typeof tFilter>[0], v as never), (k) => tGroup(k as Parameters<typeof tGroup>[0]), options),
        [tFilter, tGroup, options],
    );
}

export function SaftClient(props: Props) {
    const { books, initialPeriods, initialPlace, serverFilters } = props;
    const seedDefs = useFilterDefs(useMemo(() => ({ view: initialPlace.view, books, periods: initialPeriods }), [initialPlace.view, books, initialPeriods]));
    const filterCtx = useFilterContext(seedDefs, [...ERP_SAFT_FILTER_KEYS], { serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <SaftInner {...props} />
        </FilterProvider>
    );
}

function writePlace(place: SaftPlace): void {
    const url = new URL(window.location.href);
    for (const [name, value] of Object.entries(saftPlaceParams(place))) {
        if (value === null) url.searchParams.delete(name);
        else url.searchParams.set(name, value);
    }
    window.history.replaceState(window.history.state, '', url.toString());
}

function SaftInner({ tenantSlug, books, initialBookId, initialPeriods, today, initialPlace }: Props) {
    const t = useTranslations('modules.erp.saft');
    const { state } = useFilters();
    const [place, setPlace] = useState<SaftPlace>(initialPlace);
    useEffect(() => {
        const sync = () => {
            const params = new URLSearchParams(window.location.search);
            setPlace(saftPlaceOf((name) => params.get(name)));
        };
        window.addEventListener('popstate', sync);
        return () => window.removeEventListener('popstate', sync);
    }, []);
    const go = useCallback(
        (next: Partial<SaftPlace>) => {
            const at = { ...place, ...next };
            writePlace(at);
            setPlace(at);
        },
        [place],
    );

    const bookId = state.book?.[0] ?? initialBookId;
    const other = bookId !== null && bookId !== initialBookId;
    const bookRead = useTenantSWR<{ periods: Array<{ periodCode: string }> }>(other ? `/erp/books/${bookId}` : null);
    const periods = useMemo(
        () => (other ? saftPeriods((bookRead.data?.periods ?? []).map((p) => p.periodCode)) : initialPeriods),
        [other, initialPeriods, bookRead.data],
    );
    const period = periods.find((p) => p === state.period?.[0]) ?? defaultSaftPeriod(periods, today);
    const filterDefs = useFilterDefs(useMemo(() => ({ view: place.view, books, periods }), [place.view, books, periods]));

    const view: SaftViewProps = {
        tenantSlug,
        bookId,
        filterDefs,
        header: { title: t('title'), back: { smart: true } },
        noBook: <EmptyState icon={BulletList} title={t('noBooks')} description={t('noBooksDesc')} />,
        strip: (
            <div className="space-y-default">
                <FilingsNav tenantSlug={tenantSlug} active="saft" />
                <ToggleGroup
                    size="sm"
                    ariaLabel={t('view.label')}
                    selected={place.view}
                    selectAction={(value) => go({ view: saftViewOf(value) })}
                    options={SAFT_VIEWS.map((value) => ({ value, id: `erp-saft-view-${value}`, label: t(`view.${value}`) }))}
                />
            </div>
        ),
    };
    // A dialog belongs to the list it was opened from.
    if (place.view === 'company') return <CompanyView key={bookId} {...view} />;
    if (place.view === 'parties') return <PartiesView key={`${bookId}:${place.party}`} {...view} kind={place.party} onKind={(party) => go({ party })} />;
    if (place.view === 'codes') return <CodesView key={`${bookId}:${place.kind}`} {...view} kind={place.kind} onKind={(kind) => go({ kind })} />;
    return (
        <FileView
            key={`${bookId}:${period}`}
            {...view}
            period={period}
            periodsLoading={other && bookRead.isLoading && !bookRead.data}
            periodsFailed={bookRead.error ? <InlineNotice variant="error">{t('loadFailed')}</InlineNotice> : null}
            onGo={go}
        />
    );
}
