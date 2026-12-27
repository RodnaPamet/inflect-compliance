'use client';

/**
 * The deal pipeline (Inflect Business P04.3): a board and a list of the same
 * deals, read from the same API pages under the same filters, with the
 * pipeline report's totals above them (every deal on screen, the open
 * pipeline and what was won, per currency).
 *
 * The filters and the search live in the URL with the view (`view=list`) and
 * the open deal (`deal=<id>`), and the board keeps its scroll position for
 * the tab, so coming back from an account lands on the same cards. A move,
 * by drag or by the keyboard's Move menu, is the one move command: shown at
 * once, then laid over with the server's answer, and a refused or stale move
 * is reconciled to the deal as the server holds it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { Columns3, List, Plus } from 'lucide-react';
import { FilterToolbar } from '@/components/filters/FilterToolbar';
import { ListPageShell } from '@/components/layout/ListPageShell';
import { PageHeader } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns, DataTable, useColumnsDropdown } from '@/components/ui/table';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { useTenantMembers } from '@/components/ui/user-combobox';
import { formatDate } from '@inflect/ui/lib/format-date';
import { OfficeBuilding } from '@inflect/ui/components/ui/icons/glyphs/office-building';
import { useFollowedAddress } from '@/lib/hooks/use-followed-address';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantContext } from '@/lib/tenant-context-provider';
import type { CrmPage } from '../_shared/crm-ui';
import { useCrmHref, useCrmT, useMemberName } from '../_shared/use-crm-ui';
import { useCrmList } from '../_shared/use-crm-list';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import { DealBoard } from './DealBoard';
import { DealFormModal } from './DealFormModal';
import { DealSheet } from './DealSheet';
import { MoveDealModal, type MoveRequest } from './MoveDealModal';
import { PipelineTotals } from './PipelineTotals';
import { buildCrmDealFilters, CRM_DEAL_FILTER_KEYS, dealListPath, dealQuery, pipelineReportPath } from './filter-defs';
import {
    boardColumns,
    effectiveDeals,
    formatDealAmount,
    moveNeeds,
    pipelineRowOf,
    settledOverrides,
    STAGE_KIND_VARIANT,
    summaryRowOf,
    type CrmDealRow,
    type CrmPipelineRow,
    type CrmPipelineSummaryRow,
    type CrmStageRow,
} from './deal-ui';
import { useDealMoves } from './use-deal-moves';
import { useScrollMemory } from './use-scroll-memory';

export type DealView = 'board' | 'list';

interface Props {
    pipelines: CrmPipelineRow[];
    pipelineId: string;
    initial: CrmPage<CrmDealRow>;
    /** The API path the server read `initial` with. */
    initialPath: string;
    initialSummary: CrmPipelineSummaryRow;
    initialSummaryPath: string;
    initialFilters: Record<string, string>;
    /** The currencies the pipeline holds deals in, for the currency filter. */
    currencies: string[];
    /** The server's UTC day (`YYYY-MM-DD`), so a close-date window means the same on both sides. */
    today: string;
    mayCreate: boolean;
    /** Holds `crm.team_manage`: may choose a deal's owner. */
    mayAssign: boolean;
}

/** What an address says about the view and the open deal. */
function locationOf(address: string): { view: DealView; deal: string | null } {
    const params = new URLSearchParams(address);
    const deal = params.get('deal');
    return { view: params.get('view') === 'list' ? 'list' : 'board', deal: deal && /^[A-Za-z0-9_-]{1,64}$/.test(deal) ? deal : null };
}

function writeLocation(next: { view: DealView; deal: string | null }): void {
    const url = new URL(window.location.href);
    if (next.view === 'list') url.searchParams.set('view', 'list');
    else url.searchParams.delete('view');
    if (next.deal) url.searchParams.set('deal', next.deal);
    else url.searchParams.delete('deal');
    // `null`, so that the router hears of it: a link to the deal that was closed here is then a change.
    window.history.replaceState(null, '', url.toString());
}

/** One filter definition for the provider and the toolbar, so the two cannot drift. */
function useFilterDefs(pipelines: readonly CrmPipelineRow[], pipelineId: string, currencies: readonly string[]) {
    const t = useCrmT();
    const tGroup = useTranslations('common.filterGroups');
    const { tenantSlug } = useTenantContext();
    const roster = useTenantMembers(tenantSlug);
    const pipeline = pipelines.find((p) => p.id === pipelineId);
    return useMemo(
        () =>
            buildCrmDealFilters(t, (k) => tGroup(k as Parameters<typeof tGroup>[0]), {
                stages: pipeline ? [...pipeline.stages, ...pipeline.retiredStages] : [],
                owners: (roster.data ?? []).map((m) => ({ id: m.id, name: m.name?.trim() || m.email || m.id })),
                currencies,
            }),
        [t, tGroup, pipeline, roster.data, currencies],
    );
}

export function DealsClient(props: Props) {
    const filters = useFilterDefs(props.pipelines, props.pipelineId, props.currencies);
    const filterCtx = useFilterContext(filters, [...CRM_DEAL_FILTER_KEYS], { serverFilters: props.initialFilters });
    return (
        <FilterProvider value={filterCtx}>
            <DealsInner {...props} filterDefs={filters} />
        </FilterProvider>
    );
}

function DealsInner({
    pipelines: initialPipelines,
    pipelineId,
    initial,
    initialPath,
    initialSummary,
    initialSummaryPath,
    today: todayText,
    mayCreate,
    mayAssign,
    filterDefs,
}: Props & { filterDefs: ReturnType<typeof useFilterDefs> }) {
    const t = useCrmT();
    const locale = useLocale();
    const href = useCrmHref();
    const push = useGuardedPush();
    const { tenantSlug } = useTenantContext();
    const { state, hasActive, search } = useFilters();
    const ownerName = useMemberName(t('crm.common.unknownMember'));

    const today = useMemo(() => new Date(`${todayText}T00:00:00Z`), [todayText]);
    const query = useMemo(
        () =>
            dealQuery({
                owner: state.owner?.[0],
                stage: state.stage?.[0],
                close: state.close?.[0],
                outcome: state.outcome?.[0],
                currency: state.currency?.[0],
                q: search,
            }),
        [state.owner, state.stage, state.close, state.outcome, state.currency, search],
    );
    const filtered = hasActive || Boolean(query.q);

    // One list read for the board and the list: the same pages, the same key.
    const path = dealListPath(pipelineId, query, today);
    const pageAfter = useCallback((cursor: string) => dealListPath(pipelineId, query, today, cursor), [pipelineId, query, today]);
    const list = useCrmList<CrmDealRow>(path, pageAfter, { path: initialPath, page: initial });

    const summaryPath = pipelineReportPath(pipelineId, query, today);
    const summaryRead = useTenantSWR<CrmPipelineSummaryRow>(summaryPath, {
        fallbackData: summaryPath === initialSummaryPath ? initialSummary : undefined,
    });
    const summary = summaryRead.data ? summaryRowOf(summaryRead.data) : null;

    const pipelinesRead = useTenantSWR<{ items: CrmPipelineRow[] }>('/crm/pipelines', { fallbackData: { items: initialPipelines } });
    const pipelines = useMemo(() => (pipelinesRead.data?.items ?? initialPipelines).map(pipelineRowOf), [pipelinesRead.data, initialPipelines]);
    const pipeline = pipelines.find((p) => p.id === pipelineId) ?? null;
    const destinations = pipeline?.stages ?? [];

    const [refreshToken, setRefreshToken] = useState(0);
    const { mutate: mutateSummary } = summaryRead;
    const onSettled = useCallback(() => {
        void mutateSummary();
        setRefreshToken((n) => n + 1);
    }, [mutateSummary]);
    const moves = useDealMoves({ t, onSettled });
    const { forget, overrides } = moves;

    useEffect(() => {
        forget(settledOverrides(list.rows, overrides));
    }, [list.rows, overrides, forget]);

    const deals = useMemo(() => effectiveDeals(list.rows, overrides), [list.rows, overrides]);
    const pendingIds = useMemo(() => new Set([...overrides].filter(([, o]) => o.pending).map(([id]) => id)), [overrides]);

    // The view and the open deal, from the URL, kept there as they change. The
    // router's address, not `window.location`: that is still the page a link
    // here is being followed from (#6857).
    const address = useSearchParams()?.toString() ?? '';
    const [location, setLocation] = useState(() => locationOf(address));
    const wrote = useFollowedAddress(JSON.stringify(locationOf(address)), () => setLocation(locationOf(address)));
    useEffect(() => {
        const sync = () => setLocation(locationOf(window.location.search));
        window.addEventListener('popstate', sync);
        return () => window.removeEventListener('popstate', sync);
    }, []);
    const go = useCallback(
        (next: { view: DealView; deal: string | null }) => {
            wrote(JSON.stringify(next));
            writeLocation(next);
            setLocation(next);
        },
        [wrote],
    );
    const openDeal = useCallback((id: string) => go({ ...location, deal: id }), [go, location]);

    const [moveRequest, setMoveRequest] = useState<MoveRequest | null>(null);
    const [editing, setEditing] = useState<CrmDealRow | null>(null);
    const [creating, setCreating] = useState(false);

    const { send } = moves;
    const requestMove = useCallback(
        (deal: CrmDealRow, to: CrmStageRow) => {
            const needs = moveNeeds(deal.stageKind, to.kind);
            if (needs.lostReason || needs.note) setMoveRequest({ deal, to });
            else void send(deal, to);
        },
        [send],
    );

    const reloadAll = useCallback(() => {
        list.reload();
        void mutateSummary();
        setRefreshToken((n) => n + 1);
    }, [list, mutateSummary]);

    const scrollRoot = useRef<HTMLDivElement>(null);
    useScrollMemory(scrollRoot, tenantSlug, location.view, list.rows.length > 0);

    const { columnVisibility, setColumnVisibility, orderColumns, dropdown: columnsDropdown } = useColumnsDropdown({
        storageKey: 'inflect:col-vis:crm-deals',
        columns: [
            { id: 'title', label: t('crm.deals.colTitle'), alwaysVisible: true },
            { id: 'stage', label: t('crm.deals.colStage') },
            { id: 'amount', label: t('crm.deals.colAmount') },
            { id: 'owner', label: t('crm.deals.colOwner') },
            { id: 'close', label: t('crm.deals.colClose') },
        ],
    });

    const columns = useMemo(
        () =>
            orderColumns(createColumns<CrmDealRow>([
                {
                    id: 'title',
                    header: t('crm.deals.colTitle'),
                    accessorFn: (r) => r.title,
                    cell: ({ row }) => (
                        <span className="flex flex-col">
                            <span className="font-medium text-content-default">{row.original.title}</span>
                            <span className="text-xs text-content-muted">{row.original.accountName}</span>
                        </span>
                    ),
                },
                {
                    id: 'stage',
                    header: t('crm.deals.colStage'),
                    accessorFn: (r) => r.stageName,
                    cell: ({ row }) => (
                        <span className="flex flex-wrap items-center gap-compact">
                            <StatusBadge variant={STAGE_KIND_VARIANT[row.original.stageKind]}>{row.original.stageName}</StatusBadge>
                            {pendingIds.has(row.original.id) && <span className="text-xs text-content-muted">{t('crm.deals.move.pending')}</span>}
                        </span>
                    ),
                },
                {
                    id: 'amount',
                    header: t('crm.deals.colAmount'),
                    accessorFn: (r) => r.amountMinor,
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap tabular-nums text-content-default">
                            {formatDealAmount(row.original.amount, row.original.currency, locale)}
                        </span>
                    ),
                },
                {
                    id: 'owner',
                    header: t('crm.deals.colOwner'),
                    accessorFn: (r) => r.ownerUserId ?? '',
                    cell: ({ row }) => <span className="text-content-muted">{ownerName(row.original.ownerUserId) ?? t('crm.common.noOwner')}</span>,
                },
                {
                    id: 'close',
                    header: t('crm.deals.colClose'),
                    accessorFn: (r) => r.expectedCloseDate ?? '',
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap text-content-muted">
                            {row.original.expectedCloseDate ? formatDate(row.original.expectedCloseDate) : t('crm.deals.noDate')}
                        </span>
                    ),
                },
            ])),
        [t, locale, ownerName, pendingIds, orderColumns],
    );

    const pipelineOptions: ComboboxOption[] = pipelines.map((p) => ({ value: p.id, label: p.name }));
    const viewToggle = (
        <ToggleGroup
            size="sm"
            ariaLabel={t('crm.deals.view.label')}
            selected={location.view}
            selectAction={(value) => go({ ...location, view: value === 'list' ? 'list' : 'board' })}
            options={[
                {
                    value: 'board',
                    id: 'crm-deals-view-board',
                    label: (
                        <span className="flex items-center gap-1.5">
                            <Columns3 className="size-3.5" aria-hidden="true" />
                            <span>{t('crm.deals.view.board')}</span>
                        </span>
                    ),
                },
                {
                    value: 'list',
                    id: 'crm-deals-view-list',
                    label: (
                        <span className="flex items-center gap-1.5">
                            <List className="size-3.5" aria-hidden="true" />
                            <span>{t('crm.deals.view.list')}</span>
                        </span>
                    ),
                },
            ]}
        />
    );

    const emptyState = (
        <EmptyState
            icon={OfficeBuilding}
            title={filtered ? t('crm.deals.emptyMatchingTitle') : t('crm.deals.emptyTitle')}
            description={filtered ? t('crm.deals.emptyMatchingDesc') : t('crm.deals.emptyDesc')}
        />
    );

    return (
        <ListPageShell>
            <ListPageShell.Header>
                <PageHeader
                    title={t('crm.deals.title')}
                    description={t('crm.deals.description')}
                    actions={
                        mayCreate ? (
                            <Button variant="secondary" icon={<Plus />} onClick={() => setCreating(true)} id="crm-deal-new">
                                {t('crm.deals.newDeal')}
                            </Button>
                        ) : undefined
                    }
                    data-testid="entity-list-header"
                />
            </ListPageShell.Header>

            <ListPageShell.Filters className="space-y-section">
                {pipelines.length > 1 && (
                    <div className="max-w-xs">
                        <Combobox
                            hideSearch={pipelineOptions.length <= 8}
                            id="crm-deals-pipeline"
                            options={pipelineOptions}
                            selected={pipelineOptions.find((o) => o.value === pipelineId) ?? null}
                            setSelected={(o) => {
                                if (o && o.value !== pipelineId) push(href(`crm/deals?pipeline=${encodeURIComponent(o.value)}`));
                            }}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full', 'aria-label': t('crm.deals.pipelineLabel') }}
                            caret
                        />
                    </div>
                )}
                {summary ? (
                    <PipelineTotals summary={summary} updating={summaryRead.isValidating} />
                ) : summaryRead.error ? (
                    <InlineNotice variant="error" id="crm-deals-totals-error">
                        {t('crm.deals.totals.failed')}
                    </InlineNotice>
                ) : null}
                <FilterToolbar
                    filters={filterDefs}
                    searchId="crm-deals-search"
                    searchPlaceholder={t('crm.deals.searchPlaceholder')}
                    actions={
                        <span className="flex items-center gap-compact">
                            {viewToggle}
                            {location.view === 'list' && columnsDropdown}
                        </span>
                    }
                />
                {list.failed && (
                    <InlineNotice variant="error" id="crm-deals-error">
                        {t('crm.common.loadFailed')}
                    </InlineNotice>
                )}
                {moves.notice && (
                    <InlineNotice variant={moves.notice.variant} id="crm-deals-move-notice" onDismiss={moves.dismissNotice} dismissLabel={t('crm.deals.move.dismiss')}>
                        <span>{moves.notice.text}</span>
                        {moves.notice.retryable && (
                            <Button variant="secondary" size="sm" className="ml-2" onClick={moves.retry} id="crm-deals-move-retry">
                                {t('crm.deals.move.retry')}
                            </Button>
                        )}
                    </InlineNotice>
                )}
                <p className="sr-only" aria-live="polite" id="crm-deals-announcer">
                    {moves.announcement}
                </p>
            </ListPageShell.Filters>

            <ListPageShell.Body>
                {location.view === 'board' ? (
                    <div
                        ref={scrollRoot}
                        className="md:min-h-0 md:flex-1 md:overflow-auto"
                        role="region"
                        tabIndex={0}
                        aria-label={t('crm.deals.view.board')}
                    >
                        {summary && list.rows.length === 0 && !list.failed ? (
                            emptyState
                        ) : summary ? (
                            <DealBoard
                                columns={boardColumns(summary, query)}
                                currencies={summary.totals.all.map((x) => x.currency)}
                                deals={deals}
                                partial={list.hasMore}
                                destinations={destinations}
                                pendingIds={pendingIds}
                                selectedId={location.deal}
                                ownerName={ownerName}
                                onOpen={openDeal}
                                onMove={requestMove}
                            />
                        ) : null}
                        <LoadMoreFooter list={list} id="crm-deals-more" />
                    </div>
                ) : (
                    <div ref={scrollRoot} className="md:flex md:min-h-0 md:flex-1 md:flex-col">
                        <DataTable<CrmDealRow>
                            fillBody
                            data={deals}
                            columns={columns}
                            getRowId={(r) => r.id}
                            onRowClick={(row) => openDeal(row.original.id)}
                            selectionEnabled={false}
                            data-testid="crm-deals-table"
                            resourceName={(plural) => (plural ? t('crm.deals.resourcePlural') : t('crm.deals.resourceSingular'))}
                            emptyState={emptyState}
                            columnVisibility={columnVisibility}
                            onColumnVisibilityChange={setColumnVisibility}
                        />
                        <LoadMoreFooter list={list} id="crm-deals-more" />
                    </div>
                )}
            </ListPageShell.Body>

            {location.deal && (
                <DealSheet
                    dealId={location.deal}
                    pipelines={pipelines}
                    refreshToken={refreshToken}
                    ownerName={ownerName}
                    onClose={() => go({ ...location, deal: null })}
                    onMove={(deal) => setMoveRequest({ deal })}
                    onCorrect={(deal, changeId, to) => setMoveRequest({ deal, correction: { changeId, to } })}
                    onEdit={(deal) => setEditing(deal)}
                />
            )}
            {moveRequest && (
                <MoveDealModal
                    request={moveRequest}
                    destinations={destinations}
                    onClose={() => setMoveRequest(null)}
                    onSend={(deal, to, extras) => void send(deal, to, extras)}
                />
            )}
            <DealFormModal
                open={creating || editing !== null}
                deal={editing ?? undefined}
                pipelineId={pipelineId}
                mayAssign={mayAssign}
                onClose={() => {
                    setCreating(false);
                    setEditing(null);
                }}
                onDone={(saved) => {
                    setCreating(false);
                    setEditing(null);
                    reloadAll();
                    if (saved.pipelineId === pipelineId) openDeal(saved.id);
                }}
            />
        </ListPageShell>
    );
}
