'use client';

/**
 * What the stock of one book is worth (Inflect Business P26), one view at a
 * time:
 *
 *   Values    every item by warehouse, with its cost and its value
 *   Waiting   goods that cannot be valued yet, and what ends the wait
 *   Changes   costs and write-downs a person stated, approved by another
 *   Setup     which warehouses the book values, and by which policy
 *
 * The view, the book and each view's filters live in the URL. The status
 * strip and "Value stock" stand above every view.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import {
    costingBase,
    costingSetupPath,
    stockValueViewOf,
    type CostAdjustmentsWire,
    type CostHoldsWire,
    type CostingSetupWire,
    type CostingStatusWire,
    type StockValuesWire,
    type StockValueView,
    type StockValueViewer,
} from '@/lib/erp/costing/value-ui';
import { closeApproverPath } from '@/lib/erp/close/close-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useErpT } from '../_shared/use-erp-ui';
import { ChangesView } from './ChangesView';
import { buildStockValueFilters, STOCK_VALUE_FILTER_KEYS, type StockValueFilterOptions } from './filter-defs';
import { SetupView } from './SetupView';
import { StockValueNotice } from './StockValueNotice';
import { StockValueStrip } from './StockValueStrip';
import { useCostingRun } from './use-costing-run';
import { seedOf, type ValueSeed } from './use-value-pages';
import { ValuesView } from './ValuesView';
import { WaitingView } from './WaitingView';

type ApproverWire = { secondApprover: boolean };

interface Seeds {
    status: ValueSeed<CostingStatusWire>;
    setup: ValueSeed<CostingSetupWire>;
    values: ValueSeed<StockValuesWire>;
    holds: ValueSeed<CostHoldsWire>;
    adjustments: ValueSeed<CostAdjustmentsWire>;
    approver: ValueSeed<ApproverWire>;
}

/** What every view of the page is given. */
export interface StockValueViewProps {
    /** The book on screen; null while the workspace has none. */
    bookId: string | null;
    today: string;
    /** Null until they are read. */
    status: CostingStatusWire | null;
    setup: CostingSetupWire | null;
    filterDefs: ReturnType<typeof buildStockValueFilters>;
    strip: ReactNode;
    notice: ReactNode;
    viewer: StockValueViewer;
    seeds: Seeds;
    /** Goes up each time the stock was valued, so an open list is read again. */
    valued: number;
    go: (view: StockValueView) => void;
    /** Reads what the strip and the setup show again. */
    refresh: () => void;
}

interface Props {
    books: Array<{ id: string; code: string; entityLabel: string }>;
    initialBookId: string | null;
    today: string;
    initialView: StockValueView;
    serverFilters: Record<string, string>;
    seeds: Seeds;
    viewer: StockValueViewer;
}

function useFilterDefs(options: StockValueFilterOptions) {
    const t = useErpT();
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(() => buildStockValueFilters(t, (k) => tGroup(k as Parameters<typeof tGroup>[0]), options), [t, tGroup, options]);
}

export function StockValueClient(props: Props) {
    const { books, initialView, seeds, serverFilters } = props;
    const seedDefs = useFilterDefs(useMemo(() => ({ view: initialView, books, warehouses: seeds.setup.data?.warehouses ?? [] }), [initialView, books, seeds]));
    const filterCtx = useFilterContext(seedDefs, [...STOCK_VALUE_FILTER_KEYS], { serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <StockValueInner {...props} />
        </FilterProvider>
    );
}

/** The first view leaves the URL bare. */
function writeView(view: StockValueView): void {
    const url = new URL(window.location.href);
    if (view === 'values') url.searchParams.delete('view');
    else url.searchParams.set('view', view);
    window.history.replaceState(window.history.state, '', url.toString());
}

function StockValueInner({ books, initialBookId, today, initialView, seeds, viewer }: Props) {
    const { state } = useFilters();
    const [view, setView] = useState<StockValueView>(initialView);
    useEffect(() => {
        const sync = () => setView(stockValueViewOf(new URLSearchParams(window.location.search).get('view')));
        window.addEventListener('popstate', sync);
        return () => window.removeEventListener('popstate', sync);
    }, []);
    const go = useCallback((next: StockValueView) => {
        writeView(next);
        setView(next);
    }, []);

    const bookId = state.book?.[0] ?? initialBookId;
    const statusPath = bookId ? costingBase(bookId) : null;
    const setupPath = bookId ? costingSetupPath(bookId) : null;
    const approverPath = bookId ? closeApproverPath(bookId) : null;
    const statusRead = useTenantSWR<CostingStatusWire>(statusPath, { fallbackData: seedOf(statusPath, seeds.status) });
    const setupRead = useTenantSWR<CostingSetupWire>(setupPath, { fallbackData: seedOf(setupPath, seeds.setup) });
    const approverRead = useTenantSWR<ApproverWire>(approverPath, { fallbackData: seedOf(approverPath, seeds.approver) });
    const setup = setupRead.data ?? null;
    const filterDefs = useFilterDefs(useMemo(() => ({ view, books, warehouses: setup?.warehouses ?? [] }), [view, books, setup]));

    const { mutate: rereadStatus } = statusRead;
    const { mutate: rereadSetup } = setupRead;
    const refresh = useCallback(() => {
        void rereadStatus();
        void rereadSetup();
    }, [rereadStatus, rereadSetup]);
    const [valued, setValued] = useState(0);
    const onValued = useCallback(() => {
        refresh();
        setValued((n) => n + 1);
    }, [refresh]);
    const run = useCostingRun(bookId, onValued);

    const status = statusRead.data ?? null;
    const viewProps: StockValueViewProps = {
        bookId,
        today,
        status,
        setup,
        filterDefs,
        strip: <StockValueStrip status={status} run={run} view={view} onView={go} />,
        notice: <StockValueNotice status={status} failed={Boolean(statusRead.error) && !status} run={run.state} view={view} onView={go} />,
        // Not known is a second person needed, as the server would ask.
        viewer: { ...viewer, onePersonAllowed: approverRead.data?.secondApprover === false },
        seeds,
        valued,
        go,
        refresh,
    };
    // A dialog or a page of rows belongs to the book it was opened for.
    const key = bookId ?? 'none';
    if (view === 'waiting') return <WaitingView key={key} {...viewProps} />;
    if (view === 'changes') return <ChangesView key={key} {...viewProps} />;
    if (view === 'setup') return <SetupView key={key} {...viewProps} />;
    return <ValuesView key={key} {...viewProps} />;
}
