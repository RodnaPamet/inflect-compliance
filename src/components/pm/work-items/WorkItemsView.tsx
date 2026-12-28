'use client';

/**
 * The PM work-item view (Islestone module A3; Islestone's `WorkItemsView.tsx`,
 * same licensor, cut to A2's surface: saved views arrive with their area):
 * the list, the board (A3c), the timeline (A15) or the calendar (A17) on
 * `EntityListPage` over ONE set of filters synced to the URL, a row, card, bar
 * or chip opening the item's detail in a sheet, the create dialog, the bulk
 * actions and the Deleted view with restore. The layout, the board's swimlanes
 * and the timeline's and calendar's settings are remembered per view in the
 * browser, the timeline's Chart or Table per person.
 * Used by the
 * workspace's list (`/pm/work-items`) and a project's (`/pm/projects/<key>`).
 *
 * Every row comes from the server's cursor pages through `useWorkItemList`,
 * and every mutation is optimistic with rollback (`useWorkItemMutations`).
 * What the page offers comes from the server (`WorkItemAffordances`). Writing on many
 * items at once is no guest's (8.4g): they change an item where it opens.
 */
import { Plus } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';

import { EntityListPage } from '@/components/layout/EntityListPage';
import { useIsGuest } from '@/components/guest/guest-view';
import { ForecastAction } from '@/components/pm/analytics/forecast';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FilterProvider, useFilters } from '@/components/ui/filter';
import { useLocalStorage } from '@/components/ui/hooks';
import { BatchActionButton, createColumns, useColumnsDropdown, type TableInstance } from '@/components/ui/table';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { CUSTOM_FIELD_TYPE_SPECS, fieldIdOfOrder } from '@/lib/pm/work-items/custom-fields';
import { isListLane, isListLayout, opensToSave } from '@/lib/pm/work-items/list-address';
import { isListOrder, LIST_SORTS, type ListOrder } from '@/lib/pm/work-items/list-sorts';
import { WORKFLOW_STATE_CATEGORIES, type SavedViewAffordances, type SavedViewData, type WorkItemRow, type WorkflowStateCategory } from '@/lib/pm/work-items/types';

import { LANE_BY_VALUES, categoryColumns, isLaneableField, laneByOf, stateColumns } from './board/board-model';
import { DEFAULT_CALENDAR_SETTINGS, type CalendarSettings } from './calendar/calendar-settings';
import type { WorkItemListFilters } from './data/list-filters';
import { useLiveWorkItems } from './data/use-live-work-items';
import { useWorkConfig } from './data/use-work-config';
import { RecentMatchesNote } from './RecentMatchesNote';
import { useWorkItemList } from './data/use-work-item-list';
import { useWorkItemMutations } from './data/use-work-item-mutations';
import { useSavedView } from './data/use-saved-views';
import type { buildWorkItemFilterDefs } from './filter-defs';
import { NewWorkItemModal } from './NewWorkItemModal';
import { SavedViewsMenu } from './SavedViewsMenu';
import { DEFAULT_TIMELINE_SETTINGS, type TimelineMode, type TimelineSettings } from './timeline/timeline-settings';
import { WorkItemSheet } from './WorkItemSheet';
import { AssigneePicker } from './pickers';
import { useWorkItemColumnChoices, useWorkItemColumns } from './use-work-item-columns';
import { useListFiltersFromContext, useWorkItemFilterContext } from './use-work-item-filter-context';

// The board and its drag-and-drop library load only when a person opens the
// board, so the list's first load carries neither.
// A5c: loaded when a person who may define the project's fields opens them.
const CustomFieldsManager = dynamic(() => import('./fields/CustomFieldsManager').then((m) => m.CustomFieldsManager), { ssr: false });
const WorkItemBoard = dynamic(() => import('./board/WorkItemBoard').then((m) => m.WorkItemBoard), { ssr: false });
// The timeline, the scheduling engine it runs and (behind it, in a chunk of its own) the chart widget.
const TimelineView = dynamic(() => import('./timeline/TimelineView').then((m) => m.TimelineView), { ssr: false });
// The calendar, with the timeline's "Change dates" behind a move.
const CalendarView = dynamic(() => import('./calendar/CalendarView').then((m) => m.CalendarView), { ssr: false });

const SAVED_LAYOUT = { list: 'LIST', board: 'BOARD', timeline: 'TIMELINE', calendar: 'CALENDAR' } as const;
type WorkItemLayout = keyof typeof SAVED_LAYOUT;
const layoutOf = (stored: string): WorkItemLayout => (Object.hasOwn(SAVED_LAYOUT, stored) ? (stored as WorkItemLayout) : 'list');

export interface WorkItemsViewProps {
    /** The view's fixed scope: a project (and its team), a cycle (and its team, A6c), or none (every visible item). */
    scope: { projectId?: string; teamId?: string; cycleId?: string; milestoneId?: string };
    title: string;
    description?: ReactNode;
    /** Per-view key for the remembered columns, layout and swimlanes. */
    viewKey: string;
    /** The filters the server page read from the address, so the first render reads the page it lands on. */
    serverFilters?: Record<string, string>;
    /** A subpage's back affordance (a project's page goes back to the projects). */
    back?: { smart: true };
    /** What the views menu offers (A5c4), asked on the server; absent or `null` shows no menu. */
    savedViews?: SavedViewAffordances | null;
    /** The Forecast action for the current filters (A23c; `mayViewAnalytics`, asked on the server). */
    forecast?: boolean;
    /** Above the filters: a cycle's figures and burn-up (A6c), a project's forecast (A23c). */
    summary?: ReactNode;
    /** Links in the header beside the views menu (a project's milestones, A7b). */
    links?: ReactNode;
}

interface DeletedRow extends WorkItemRow {
    deletedAt: string;
}

function BulkBar({ table, teamId }: { table: TableInstance<WorkItemRow>; teamId: string | undefined }) {
    const tBulk = useTranslations('modules.pm.workItems');
    const config = useWorkConfig();
    const can = config.affordances;
    const mutations = useWorkItemMutations();
    const rows = table.getSelectedRowModel().rows.map((r) => r.original);
    const done = () => table.resetRowSelection();
    // The scope's states for one team; across teams, the five categories
    // (each item goes to its own team's default state of that category).
    const stateOptions: ComboboxOption[] = teamId
        ? config.statesOfTeam(teamId).map((s) => ({ value: `state:${s.id}`, label: s.name }))
        : WORKFLOW_STATE_CATEGORIES.map((c) => ({ value: `category:${c}`, label: tBulk(`category.${c}`) }));
    return (
        <>
            {/* The buttons name themselves: a combobox trigger without a name is announced as "Select…". */}
            {can.edit && (
                <Combobox
                    selected={null}
                    setSelected={(o) => {
                        if (!o) return;
                        const [kind, value] = o.value.split(':') as [string, string];
                        void mutations.bulkState(rows, kind === 'state' ? { stateId: value } : { stateCategory: value as WorkflowStateCategory });
                        done();
                    }}
                    options={stateOptions}
                    hideSearch
                    trigger={<BatchActionButton aria-label={tBulk('bulk.setState')}>{tBulk('bulk.setState')}</BatchActionButton>}
                />
            )}
            {can.assign && (
                <AssigneePicker
                    projectId={rows.map((r) => r.projectId)}
                    trigger={<BatchActionButton aria-label={tBulk('bulk.assign')}>{tBulk('bulk.assign')}</BatchActionButton>}
                    value={null}
                    onChange={(assigneeId) => {
                        void mutations.bulkAssign(rows, assigneeId);
                        done();
                    }}
                />
            )}
            {can.delete && (
                <BatchActionButton
                    variant="danger"
                    onClick={(e) => {
                        e.stopPropagation();
                        mutations.bulkRemove(rows);
                        done();
                    }}
                >
                    {tBulk('bulk.delete')}
                </BatchActionButton>
            )}
        </>
    );
}

function DeletedView({ onBack }: { onBack: () => void }) {
    const tDeleted = useTranslations('modules.pm.workItems');
    const mutations = useWorkItemMutations();
    const { data, error, isLoading } = useTenantSWR<{ rows: DeletedRow[]; truncated: boolean }>('/pm/work-items/deleted');
    useLiveWorkItems();
    const columns = useMemo(
        () =>
            createColumns<DeletedRow>([
                { id: 'key', header: tDeleted('col.key'), cell: ({ row }) => <span className="font-mono text-xs">{row.original.key}</span> },
                { id: 'title', header: tDeleted('col.title'), cell: ({ row }) => row.original.title },
                {
                    id: 'restore',
                    header: '',
                    cell: ({ row }) => (
                        <Button
                            variant="secondary"
                            size="sm"
                            text={tDeleted('deleted.restore')}
                            aria-label={tDeleted('deleted.restoreItem', { key: row.original.key })}
                            onClick={() => void mutations.restore(row.original)}
                        />
                    ),
                },
            ]),
        [tDeleted, mutations],
    );
    return (
        <EntityListPage<DeletedRow>
            header={{
                title: tDeleted('deleted.title'),
                description: data?.truncated ? tDeleted('deleted.truncated') : tDeleted('deleted.description'),
                actions: <Button variant="secondary" text={tDeleted('deleted.back')} onClick={onBack} />,
            }}
            table={{
                data: data?.rows ?? [],
                columns,
                loading: isLoading,
                error: error ? tDeleted('list.loadFailed') : undefined,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                emptyState: tDeleted('deleted.empty'),
                'data-testid': 'pm-work-items-deleted-table',
            }}
        />
    );
}

export function WorkItemsView(props: WorkItemsViewProps) {
    const filterScope = useMemo(
        () => ({ projectId: props.scope.projectId, teamId: props.scope.teamId, fixedCycle: !!props.scope.cycleId, fixedMilestone: !!props.scope.milestoneId }),
        [props.scope.projectId, props.scope.teamId, props.scope.cycleId, props.scope.milestoneId],
    );
    const { filterCtx, filterDefs } = useWorkItemFilterContext(filterScope, props.serverFilters);
    return (
        <FilterProvider value={filterCtx}>
            <WorkItemsViewBody {...props} filterDefs={filterDefs} />
        </FilterProvider>
    );
}

function WorkItemsViewBody({ scope, title, description, viewKey, back, filterDefs, savedViews, forecast = false, summary, links }: WorkItemsViewProps & { filterDefs: ReturnType<typeof buildWorkItemFilterDefs>['filters'] }) {
    const tBody = useTranslations('modules.pm.workItems');
    const config = useWorkConfig();
    const can = config.affordances;
    const guest = useIsGuest();
    const editsHere = can.edit && !guest;
    const [creating, setCreating] = useState<{ stateId?: string } | null>(null);
    const [sheetId, setSheetId] = useState<string | null>(null);
    const [showDeleted, setShowDeleted] = useState(false);
    const [fieldsOpen, setFieldsOpen] = useState(false);
    const router = useRouter();
    const mayManageFields = can.manageCustomFields && !!scope.projectId;
    const [storedLayout, setLayout] = useLocalStorage<string>(`inflect:pm:work-items:layout:${viewKey}`, 'list');
    const [storedLaneBy, setLaneBy] = useLocalStorage<string>(`inflect:pm:work-items:lanes:${viewKey}`, 'none');
    const [storedSort, setSort] = useLocalStorage<string>(`inflect:pm:work-items:sort:${viewKey}`, 'manual');
    // A15: the timeline's settings per view, and Chart or Table per person.
    const [storedTimeline, setTimelineSettings] = useLocalStorage<TimelineSettings>(`inflect:pm:work-items:timeline:${viewKey}`, DEFAULT_TIMELINE_SETTINGS);
    const [storedTimelineMode, setTimelineMode] = useLocalStorage<TimelineMode>('inflect:pm:work-items:timeline-mode', 'chart');
    const timelineSettings = useMemo(() => ({ ...DEFAULT_TIMELINE_SETTINGS, ...storedTimeline }), [storedTimeline]);
    // A17: whether the calendar shows cycles, and milestones and due dates, per view.
    const [storedCalendar, setCalendarSettings] = useLocalStorage<CalendarSettings>(`inflect:pm:work-items:calendar:${viewKey}`, DEFAULT_CALENDAR_SETTINGS);
    const calendarSettings = useMemo(() => ({ ...DEFAULT_CALENDAR_SETTINGS, ...storedCalendar }), [storedCalendar]);
    // The remembered layout and sort are read from storage after the first render (the hook's effect, which runs
    // before this one); no rows are read until they are known, so a view never reads a list it will not show.
    // Until then the list is loading, never empty: the server's page would else say "No work items yet".
    const [rememberedKnown, setRememberedKnown] = useState(false);
    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- storage is read after mount, by design
        setRememberedKnown(true);
    }, []);
    // A5c: the page's live fields decide which field sorts exist; a remembered one whose field is gone falls back.
    const sortableFields = useMemo(() => config.customFields.filter((f) => !f.archived && CUSTOM_FIELD_TYPE_SPECS[f.type].sortable), [config]);
    const sortFieldId = fieldIdOfOrder(storedSort);
    const sort: ListOrder = sortFieldId
        ? sortableFields.some((f) => f.id === sortFieldId)
            ? (storedSort as ListOrder)
            : 'manual'
        : (LIST_SORTS as readonly string[]).includes(storedSort)
          ? (storedSort as ListOrder)
          : 'manual';
    const layout = layoutOf(storedLayout);
    const laneBy = laneByOf(storedLaneBy, config.customFields);
    const columnChoices = useWorkItemColumnChoices();
    const columnsGear = useColumnsDropdown({ storageKey: `inflect:pm:col-vis:work-items:${viewKey}`, columns: columnChoices });
    const fromContext = useListFiltersFromContext();
    const filterApi = useFilters();
    const { search } = filterApi;
    const searchParams = useSearchParams();
    const [activeViewId, setActiveViewId] = useState<string | null>(searchParams?.get('view') ?? null);

    // A5c4: the current state as a view stores it, and a view applied over it.
    const snapshot = useCallback(
        () => ({
            layout: SAVED_LAYOUT[layout],
            config: {
                filters: Object.fromEntries(Object.entries(filterApi.state).filter(([, v]) => v.length > 0)),
                ...(filterApi.search ? { q: filterApi.search } : {}),
                sort,
                laneBy,
                columns: columnChoices.filter((c) => columnsGear.columnVisibility[c.id] !== false).map((c) => c.id),
                timeline: timelineSettings,
                calendar: calendarSettings,
            },
        }),
        [layout, filterApi.state, filterApi.search, sort, laneBy, columnChoices, columnsGear.columnVisibility, timelineSettings, calendarSettings],
    );
    const applyView = useCallback(
        (view: SavedViewData) => {
            filterApi.clearAll();
            for (const [key, values] of Object.entries(view.config.filters ?? {})) if (values.length) filterApi.add(key, values);
            filterApi.setSearch(view.config.q ?? '');
            setLayout(layoutOf(view.layout.toLowerCase()));
            if (view.config.timeline) setTimelineSettings(view.config.timeline);
            if (view.config.calendar) setCalendarSettings(view.config.calendar);
            setLaneBy(view.config.laneBy || 'none');
            setSort(view.config.sort || 'manual');
            if (view.config.columns) {
                const visible = new Set(view.config.columns);
                const map: Record<string, boolean> = {};
                for (const c of columnChoices) map[c.id] = c.alwaysVisible === true || visible.has(c.id);
                columnsGear.setColumnVisibility(map);
            }
        },
        [filterApi, setLayout, setLaneBy, setSort, setTimelineSettings, setCalendarSettings, columnChoices, columnsGear],
    );
    // `?view=<id>` (the Views page's links) applies that view once it has loaded.
    const deepLinkId = savedViews ? (searchParams?.get('view') ?? null) : null;
    const { data: deepLinked } = useSavedView(deepLinkId);
    const [appliedDeepLink, setAppliedDeepLink] = useState<string | null>(null);
    useEffect(() => {
        if (!deepLinked || appliedDeepLink === deepLinked.id) return;
        // eslint-disable-next-line react-hooks/set-state-in-effect -- apply the linked view once it has loaded
        setAppliedDeepLink(deepLinked.id);
        setActiveViewId(deepLinked.id);
        applyView(deepLinked);
    }, [deepLinked, appliedDeepLink, applyView]);
    // `?layout=timeline` (a roadmap bar, A16e) opens that layout, `?sort=` and `?lanes=` (a list the assistant
    // showed, 7.3) that order and those lanes, and each is remembered as a choice is.
    const deepLayout = searchParams?.get('layout') ?? '';
    const deepSort = searchParams?.get('sort') ?? '';
    const deepLanes = searchParams?.get('lanes') ?? '';
    useEffect(() => {
        if (isListLayout(deepLayout)) setLayout(deepLayout);
        if (isListOrder(deepSort)) setSort(deepSort);
        if (isListLane(deepLanes)) setLaneBy(deepLanes);
    }, [deepLayout, deepSort, deepLanes, setLayout, setSort, setLaneBy]);
    // `?save=view` opens "Save view" once: it leaves the address, so neither a reload nor a copied link asks again.
    const asksToSave = opensToSave(searchParams);
    const [startSaving] = useState(asksToSave);
    useEffect(() => {
        if (!asksToSave) return;
        const url = new URL(window.location.href);
        url.searchParams.delete('save');
        window.history.replaceState(window.history.state, '', url.toString());
    }, [asksToSave]);
    const filters = useMemo<WorkItemListFilters>(
        () => ({
            ...fromContext,
            ...(scope.projectId ? { projectId: scope.projectId } : {}),
            // A6c: a cycle's page reads that cycle's items, its team's.
            ...(scope.cycleId ? { cycleId: scope.cycleId, ...(scope.teamId ? { teamId: scope.teamId } : {}) } : {}),
            // A7b: a milestone's page reads that milestone's items, its project's.
            ...(scope.milestoneId ? { milestoneId: scope.milestoneId } : {}),
            order: sort,
        }),
        [fromContext, scope.projectId, scope.cycleId, scope.milestoneId, scope.teamId, sort],
    );
    // The board reads one list per column, the timeline its whole scope and the calendar its month; the list's own read is off while one of them shows.
    const list = useWorkItemList(filters, { enabled: rememberedKnown && layout === 'list' });
    const baseColumns = useWorkItemColumns({ extended: true });
    const columns = useMemo(() => columnsGear.orderColumns(baseColumns), [columnsGear, baseColumns]);
    // A15: a cycle's page shades the cycle's days on the timeline.
    const cycleRange = useMemo(() => {
        const cycle = scope.cycleId ? config.cycles.find((c) => c.id === scope.cycleId) : undefined;
        return cycle ? { start: cycle.startsOn, end: cycle.endsOn } : undefined;
    }, [config, scope.cycleId]);
    const boardColumns = useMemo(() => (scope.teamId ? stateColumns(config.statesOfTeam(scope.teamId)) : categoryColumns()), [scope.teamId, config]);
    const laneOptions: ComboboxOption[] = [
        ...LANE_BY_VALUES.map((v) => ({ value: v, label: tBody(`lanes.${v}`) })),
        // A5c3: a project's page groups by each live laneable field too.
        ...config.customFields.filter((f) => !f.archived && isLaneableField(f.type)).map((f) => ({ value: `cf:${f.id}`, label: tBody('lanes.field', { field: f.name }) })),
    ];
    const sortOptions: ComboboxOption[] = [
        ...LIST_SORTS.map((v) => ({ value: v, label: tBody(`sort.${v}`) })),
        ...sortableFields.map((f) => ({ value: `cf:${f.id}`, label: f.name })),
    ];

    if (showDeleted) return <DeletedView onBack={() => setShowDeleted(false)} />;

    const createButton = can.create ? <Button id="pm-new-work-item-btn" variant="primary" icon={<Plus className="size-4" aria-hidden />} text={tBody('list.create')} onClick={() => setCreating({})} /> : null;
    const actions = (
        <div className="flex flex-wrap items-center gap-tight">
            {links}
            {savedViews && (
                <SavedViewsMenu
                    projectId={scope.projectId ?? null}
                    affordances={savedViews}
                    snapshot={snapshot}
                    onApply={applyView}
                    activeViewId={activeViewId}
                    onActiveChange={setActiveViewId}
                    startSaving={startSaving}
                />
            )}
            {forecast && <ForecastAction filters={filters} />}
            <ToggleGroup
                ariaLabel={tBody('layout.label')}
                options={[
                    { value: 'list', label: tBody('layout.list') },
                    { value: 'board', label: tBody('layout.board') },
                    { value: 'timeline', label: tBody('layout.timeline') },
                    { value: 'calendar', label: tBody('layout.calendar') },
                ]}
                selected={layout}
                selectAction={(v) => setLayout(layoutOf(v))}
            />
            {layout === 'list' && (
                <Combobox
                    selected={sortOptions.find((o) => o.value === sort) ?? null}
                    setSelected={(o) => o && setSort(o.value)}
                    options={sortOptions}
                    hideSearch
                    caret
                    buttonProps={{ 'aria-label': tBody('sort.choose') }}
                />
            )}
            {layout === 'list' && columnsGear.dropdown}
            {layout === 'board' && (
                <Combobox
                    selected={laneOptions.find((o) => o.value === laneBy) ?? null}
                    setSelected={(o) => o && setLaneBy(o.value)}
                    options={laneOptions}
                    hideSearch
                    caret
                    buttonProps={{ 'aria-label': tBody('lanes.choose') }}
                />
            )}
            {mayManageFields && <Button id="pm-custom-fields-btn" variant="secondary" text={tBody('customFields.manage')} onClick={() => setFieldsOpen(true)} />}
            {can.delete && layout === 'list' && <Button id="pm-deleted-work-items-btn" variant="ghost" text={tBody('deleted.open')} onClick={() => setShowDeleted(true)} />}
        </div>
    );
    const header = { title, description, actions, ...(back ? { back } : {}) };
    const filterBar = { defs: filterDefs, searchId: 'pm-work-items-search', searchPlaceholder: tBody('list.searchPlaceholder'), toolbarLeading: createButton };
    const overlays = (
        <>
            <NewWorkItemModal
                open={creating !== null}
                onOpenChange={(open) => {
                    if (!open) setCreating(null);
                }}
                initial={{ projectId: scope.projectId ?? (scope.cycleId ? config.projects.find((p) => !p.archived && p.teamId === scope.teamId)?.id : undefined), stateId: creating?.stateId, cycleId: scope.cycleId, milestoneId: scope.milestoneId }}
                onCreated={(item) => setSheetId(item.id)}
            />
            <WorkItemSheet workItemId={sheetId} onClose={() => setSheetId(null)} onOpenItem={(r) => setSheetId(r.id)} />
            {mayManageFields && fieldsOpen && (
                <CustomFieldsManager
                    projectId={scope.projectId!}
                    projectName={title}
                    open={fieldsOpen}
                    onOpenChange={(open) => {
                        setFieldsOpen(open);
                        // The views render with the server page's fields: read them again.
                        if (!open) router.refresh();
                    }}
                />
            )}
        </>
    );
    if (layout === 'timeline') {
        return (
            <EntityListPage<WorkItemRow>
                header={header}
                kpis={summary}
                filters={filterBar}
                body={
                    <TimelineView
                        filters={filters}
                        scopeProjectId={scope.projectId}
                        settings={timelineSettings}
                        onSettingsChange={setTimelineSettings}
                        mode={storedTimelineMode === 'table' ? 'table' : 'chart'}
                        onModeChange={setTimelineMode}
                        onOpen={setSheetId}
                        highlightRange={cycleRange}
                        canEdit={editsHere}
                    />
                }
            >
                {overlays}
            </EntityListPage>
        );
    }
    if (layout === 'calendar') {
        return (
            <EntityListPage<WorkItemRow>
                header={header}
                kpis={summary}
                filters={filterBar}
                body={<CalendarView filters={filters} settings={calendarSettings} onSettingsChange={setCalendarSettings} onOpen={setSheetId} canEdit={editsHere} />}
            >
                {overlays}
            </EntityListPage>
        );
    }
    if (layout === 'board') {
        return (
            <EntityListPage<WorkItemRow>
                header={header}
                kpis={summary}
                filters={filterBar}
                body={
                    <WorkItemBoard
                        scope={filters}
                        columns={boardColumns}
                        laneBy={laneBy}
                        onOpen={(row) => setSheetId(row.id)}
                        onCreate={can.create ? (stateId) => setCreating({ stateId }) : undefined}
                        canEdit={editsHere}
                        canAssign={can.assign && !guest}
                    />
                }
            >
                {overlays}
            </EntityListPage>
        );
    }
    return (
        <EntityListPage<WorkItemRow>
            header={header}
            kpis={summary}
            filters={filterBar}
            banner={list.contentMatchesBounded ? <RecentMatchesNote /> : undefined}
            table={{
                data: list.items,
                columns,
                columnVisibility: columnsGear.columnVisibility,
                loading: list.isLoading || !rememberedKnown,
                error: list.error ? tBody('list.loadFailed') : undefined,
                getRowId: (r) => r.id,
                onRowClick: (row) => setSheetId(row.original.id),
                onReachEnd: list.hasMore ? list.loadMore : undefined,
                selectionEnabled: !guest && (can.edit || can.assign || can.delete),
                selectionControls: (table) => <BulkBar table={table} teamId={scope.teamId} />,
                emptyState: search ? tBody('list.noMatches') : tBody('list.empty'),
                resourceName: (plural) => (plural ? tBody('list.resourcePlural') : tBody('list.resource')),
                'data-testid': 'pm-work-items-table',
            }}
        >
            {overlays}
        </EntityListPage>
    );
}
