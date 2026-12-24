'use client';

/**
 * The stock check (Inflect Business P26), one view at a time over one book:
 *
 *   Month         a month's stock held against the ledger, before it is closed
 *   Not billed    goods that came in and have no bill yet, on any day
 *   Audit exports the files an outside auditor asks for
 *
 * The view, the book, the month and the day live in the URL.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { assetPeriods, currentAssetPeriod, type AssetPeriod } from '@/lib/erp/assets/register-ui';
import { closeApproverPath, type CloseApproverSettingWire } from '@/lib/erp/close/close-ui';
import {
    isDayText,
    STOCK_CHECK_VIEWS,
    stockCheckViewOf,
    type NotBilledWire,
    type StockCheckView,
    type StockCheckViewer,
    type StockExportsWire,
    type StockMonthWire,
} from '@/lib/erp/costing/check-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { seedFor, type AssetSeed } from '../assets/use-asset-pages';
import { BilledView } from './BilledView';
import { ExportsView } from './ExportsView';
import { buildErpStockCheckFilters, ERP_STOCK_CHECK_FILTER_KEYS, type StockCheckFilterOptions } from './filter-defs';
import { MonthView } from './MonthView';

interface Seeds {
    month: AssetSeed<StockMonthWire>;
    billed: AssetSeed<NotBilledWire>;
    exports: AssetSeed<StockExportsWire>;
    approver: AssetSeed<CloseApproverSettingWire>;
}

/** What every view of the page is given. */
export interface StockCheckViewProps {
    /** The book on screen; null while the workspace has none. */
    bookId: string | null;
    today: string;
    filterDefs: ReturnType<typeof buildErpStockCheckFilters>;
    /** The switch between the views, shown under each view's figures. */
    viewSwitch: ReactNode;
    viewer: StockCheckViewer;
    seeds: Seeds;
}

interface Props {
    books: Array<{ id: string; code: string; entityLabel: string }>;
    initialBookId: string | null;
    initialPeriods: AssetPeriod[];
    today: string;
    initialView: StockCheckView;
    initialAsOf: string;
    serverFilters: Record<string, string>;
    seeds: Seeds;
    viewer: StockCheckViewer;
}

function useFilterDefs(options: StockCheckFilterOptions) {
    const tModules = useTranslations('modules');
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(
        () => buildErpStockCheckFilters((k) => tModules(k as Parameters<typeof tModules>[0]), (k) => tGroup(k as Parameters<typeof tGroup>[0]), options),
        [tModules, tGroup, options],
    );
}

/** The newest month first: that is the one being checked. */
const codesOf = (periods: readonly AssetPeriod[]) => assetPeriods(periods).map((p) => p.periodCode).reverse();

export function StockCheckClient(props: Props) {
    const { books, initialPeriods, initialView, serverFilters } = props;
    const seedDefs = useFilterDefs(useMemo(() => ({ view: initialView, books, periods: codesOf(initialPeriods) }), [initialView, books, initialPeriods]));
    const filterCtx = useFilterContext(seedDefs, [...ERP_STOCK_CHECK_FILTER_KEYS], { serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <StockCheckInner {...props} />
        </FilterProvider>
    );
}

/** The first view and today leave the URL bare. */
function writeParam(name: 'view' | 'asOf', value: string | null): void {
    const url = new URL(window.location.href);
    if (value === null) url.searchParams.delete(name);
    else url.searchParams.set(name, value);
    window.history.replaceState(window.history.state, '', url.toString());
}

function StockCheckInner({ books, initialBookId, initialPeriods, today, initialView, initialAsOf, seeds, viewer }: Props) {
    const t = useTranslations('modules');
    const { state } = useFilters();
    const [view, setView] = useState<StockCheckView>(initialView);
    const [asOf, setAsOf] = useState(initialAsOf);
    useEffect(() => {
        const sync = () => {
            const at = new URLSearchParams(window.location.search);
            const day = at.get('asOf');
            setView(stockCheckViewOf(at.get('view')));
            setAsOf(isDayText(day) ? day : today);
        };
        window.addEventListener('popstate', sync);
        return () => window.removeEventListener('popstate', sync);
    }, [today]);
    const go = useCallback((next: StockCheckView) => {
        writeParam('view', next === 'month' ? null : next);
        setView(next);
    }, []);
    const goDay = useCallback(
        (day: string) => {
            writeParam('asOf', day === today ? null : day);
            setAsOf(day);
        },
        [today],
    );

    const bookId = state.book?.[0] ?? initialBookId;
    const bookRead = useTenantSWR<{ periods: AssetPeriod[] }>(bookId ? `/erp/books/${encodeURIComponent(bookId)}` : null, {
        fallbackData: bookId === initialBookId ? { periods: initialPeriods } : undefined,
    });
    const periods = useMemo(() => bookRead.data?.periods ?? [], [bookRead.data]);
    const approverPath = bookId ? closeApproverPath(bookId) : null;
    const approver = useTenantSWR<CloseApproverSettingWire>(approverPath, { fallbackData: seedFor(approverPath, seeds.approver) });
    const filterDefs = useFilterDefs(useMemo(() => ({ view, books, periods: codesOf(periods) }), [view, books, periods]));

    const viewProps: StockCheckViewProps = {
        bookId,
        today,
        filterDefs,
        viewSwitch: (
            <ToggleGroup
                size="sm"
                ariaLabel={t('erp.stockCheck.view.label')}
                selected={view}
                selectAction={(value) => go(stockCheckViewOf(value))}
                options={STOCK_CHECK_VIEWS.map((value) => ({ value, id: `erp-stock-check-view-${value}`, label: t(`erp.stockCheck.view.${value}`) }))}
            />
        ),
        // Not known is a second person needed, as the server would ask.
        viewer: { ...viewer, onePersonAllowed: approver.data?.secondApprover === false },
        seeds,
    };
    // A dialog or a page of rows belongs to the book it was opened for.
    const key = bookId ?? 'none';
    if (view === 'billed') return <BilledView key={key} {...viewProps} asOf={asOf} onAsOf={goDay} />;
    if (view === 'exports') return <ExportsView key={key} {...viewProps} />;
    return <MonthView key={key} {...viewProps} periodCode={state.period?.[0] ?? currentAssetPeriod(periods, today)} />;
}
