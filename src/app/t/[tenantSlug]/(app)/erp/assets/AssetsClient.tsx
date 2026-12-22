'use client';

/**
 * The fixed-asset register (Inflect Business P18), one view at a time over
 * one book:
 *
 *   Register      every asset with what it cost and what it is carried at
 *   Movements     opening, additions, disposals and closing between two months
 *   Depreciation  the monthly batches, prepared by one person and approved by
 *                 another
 *   Classes       the accounts and lives new assets start from
 *
 * The view, the book and each view's filter live in the URL. The status strip
 * stands above every view.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import {
    assetClassesPath,
    assetListPath,
    assetPeriods,
    assetViewOf,
    depreciationPath,
    type AssetClassesWire,
    type AssetClassRow,
    type AssetPeriod,
    type AssetsWire,
    type AssetView,
    type AssetViewer,
    type DepreciationRunsWire,
    type RollForwardWire,
} from '@/lib/erp/assets/register-ui';
import { closeApproverPath, type CloseApproverSettingWire } from '@/lib/erp/close/close-ui';
import { AssetsStrip } from './AssetsStrip';
import { ClassesView } from './ClassesView';
import { DepreciationView } from './DepreciationView';
import { buildErpAssetFilters, ERP_ASSET_FILTER_KEYS, type AssetFilterOptions } from './filter-defs';
import { MovementsView } from './MovementsView';
import { RegisterView } from './RegisterView';
import { seedFor, type AssetSeed } from './use-asset-pages';
import { assetReadRefusal, useAssetRefusal } from './use-asset-send';

interface Seeds {
    classes: AssetSeed<AssetClassesWire>;
    assets: AssetSeed<AssetsWire>;
    movements: AssetSeed<RollForwardWire>;
    runs: AssetSeed<DepreciationRunsWire>;
    approver: AssetSeed<CloseApproverSettingWire>;
}

/** What every view of the page is given. */
export interface AssetViewProps {
    /** The book on screen; null while the workspace has none. */
    bookId: string | null;
    /** The book's months from the euro on, oldest first. */
    periods: readonly AssetPeriod[];
    today: string;
    filterDefs: ReturnType<typeof buildErpAssetFilters>;
    strip: ReactNode;
    /** Why the book's register cannot be read, when it cannot. */
    notice: ReactNode;
    /** Null until they are read. */
    classes: readonly AssetClassRow[] | null;
    /** The last month whose depreciation is posted, as far as is read. */
    lastPosted: string | null;
    viewer: AssetViewer;
    seeds: Seeds;
    /** Reads what the strip and the classes show again. */
    refresh: () => void;
}

interface Props {
    books: Array<{ id: string; code: string; entityLabel: string }>;
    initialBookId: string | null;
    initialPeriods: AssetPeriod[];
    today: string;
    initialView: AssetView;
    serverFilters: Record<string, string>;
    seeds: Seeds;
    viewer: AssetViewer;
}

function useFilterDefs(options: AssetFilterOptions) {
    const tModules = useTranslations('modules');
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(
        () => buildErpAssetFilters((k, v) => tModules(k, v as never), (k) => tGroup(k as Parameters<typeof tGroup>[0]), options),
        [tModules, tGroup, options],
    );
}

const codesOf = (periods: readonly AssetPeriod[]) => assetPeriods(periods).map((p) => p.periodCode);

export function AssetsClient(props: Props) {
    const { books, initialPeriods, initialView, seeds, serverFilters } = props;
    const seedDefs = useFilterDefs(
        useMemo(() => ({ view: initialView, books, periods: codesOf(initialPeriods), classes: seeds.classes.data?.classes ?? [] }), [initialView, books, initialPeriods, seeds]),
    );
    const filterCtx = useFilterContext(seedDefs, [...ERP_ASSET_FILTER_KEYS], { serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <AssetsInner {...props} />
        </FilterProvider>
    );
}

/** The first view leaves the URL bare. */
function writeView(view: AssetView): void {
    const url = new URL(window.location.href);
    if (view === 'register') url.searchParams.delete('view');
    else url.searchParams.set('view', view);
    window.history.replaceState(window.history.state, '', url.toString());
}

function AssetsInner({ books, initialBookId, initialPeriods, today, initialView, seeds, viewer }: Props) {
    const t = useTranslations('modules');
    const refusal = useAssetRefusal();
    const { state } = useFilters();
    const [view, setView] = useState<AssetView>(initialView);
    useEffect(() => {
        const sync = () => setView(assetViewOf(new URLSearchParams(window.location.search).get('view')));
        window.addEventListener('popstate', sync);
        return () => window.removeEventListener('popstate', sync);
    }, []);
    const go = useCallback((next: AssetView) => {
        writeView(next);
        setView(next);
    }, []);

    const bookId = state.book?.[0] ?? initialBookId;
    const bookRead = useTenantSWR<{ periods: AssetPeriod[] }>(bookId ? `/erp/books/${bookId}` : null, {
        fallbackData: bookId === initialBookId ? { periods: initialPeriods } : undefined,
    });
    const periods = useMemo(() => assetPeriods(bookRead.data?.periods ?? []), [bookRead.data]);

    const classesPath = bookId ? assetClassesPath(bookId) : null;
    const runsPath = bookId ? depreciationPath(bookId) : null;
    const classesRead = useTenantSWR<AssetClassesWire>(classesPath, { fallbackData: seedFor(classesPath, seeds.classes) });
    const waitingRead = useTenantSWR<AssetsWire>(bookId ? assetListPath(bookId, { status: 'PENDING_APPROVAL' }) : null);
    const runsRead = useTenantSWR<DepreciationRunsWire>(runsPath, { fallbackData: seedFor(runsPath, seeds.runs) });
    const approverPath = bookId ? closeApproverPath(bookId) : null;
    const approverRead = useTenantSWR<CloseApproverSettingWire>(approverPath, { fallbackData: seedFor(approverPath, seeds.approver) });
    const classes = classesRead.data?.classes ?? null;
    const filterDefs = useFilterDefs(useMemo(() => ({ view, books, periods: codesOf(periods), classes: classes ?? [] }), [view, books, periods, classes]));

    const { mutate: rereadClasses } = classesRead;
    const { mutate: rereadWaiting } = waitingRead;
    const { mutate: rereadRuns } = runsRead;
    const { mutate: rereadApprover } = approverRead;
    const refresh = useCallback(() => {
        void rereadClasses();
        void rereadWaiting();
        void rereadRuns();
        void rereadApprover();
    }, [rereadClasses, rereadWaiting, rereadRuns, rereadApprover]);

    const failed = classesRead.error;
    const refused = failed ? assetReadRefusal(failed) : null;
    const viewProps: AssetViewProps = {
        bookId,
        periods,
        today,
        filterDefs,
        strip: <AssetsStrip waiting={waitingRead.data ?? null} runs={runsRead.data ?? null} view={view} onView={go} />,
        notice: failed ? (
            <InlineNotice variant={refused ? 'warning' : 'error'} id="erp-assets-notice">
                {refused ? refusal(refused.reason, refused.details) : t('erp.assetRegister.loadFailed')}
            </InlineNotice>
        ) : undefined,
        classes,
        lastPosted: runsRead.data?.runs.find((r) => r.runStatus === 'POSTED')?.periodCode ?? null,
        // Not known is a second person needed, as the server would ask.
        viewer: { ...viewer, onePersonAllowed: approverRead.data?.secondApprover === false },
        seeds,
        refresh,
    };
    // A dialog or a page of rows belongs to the book it was opened for.
    const key = bookId ?? 'none';
    if (view === 'movements') return <MovementsView key={key} {...viewProps} />;
    if (view === 'depreciation') return <DepreciationView key={key} {...viewProps} />;
    if (view === 'classes') return <ClassesView key={key} {...viewProps} />;
    return <RegisterView key={key} {...viewProps} />;
}
