'use client';

/**
 * CRM's follow-ups (Inflect Business P05.2): a list and a board of the same
 * tasks, read from the same API pages under the same filters.
 *
 *   When   My day (due by the end of today, overdue included, and what was
 *          done today), overdue, every open task, or done: the page's
 *          segmented view, one of them always shown
 *   Whose  mine by default, the whole team's, nobody's yet, or one
 *          colleague's: the toolbar's filter (`filter-defs.ts`)
 *
 * The filter, the view (`when`, `view=board`) and the open task (`task=<id>`)
 * live in the URL. Every change to a task is one of its commands, sent with
 * the version on screen; after each one the list, the board and the sheet
 * read again, so a task completed here leaves Overdue at once.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Columns3, List, Plus } from 'lucide-react';
import { FilterToolbar } from '@/components/filters/FilterToolbar';
import { ListPageShell } from '@/components/layout/ListPageShell';
import { PageHeader } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns, DataTable, useColumnsDropdown } from '@/components/ui/table';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { useTenantMembers } from '@/components/ui/user-combobox';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { useTenantContext } from '@/lib/tenant-context-provider';
import type { CrmPage } from '../_shared/crm-ui';
import { useCrmT, useMemberName } from '../_shared/use-crm-ui';
import { useCrmList } from '../_shared/use-crm-list';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import { buildCrmTaskFilters, CRM_TASK_FILTER_KEYS } from './filter-defs';
import { TaskBoard } from './TaskBoard';
import { TaskDue } from './TaskDue';
import { TaskFormModal } from './TaskFormModal';
import { TaskSheet } from './TaskSheet';
import {
    TASK_STATUS_VARIANT,
    TASK_WHEN_VALUES,
    taskListPath,
    taskWhenOf,
    taskWhoOf,
    type CrmTaskRow,
    type TaskListQuery,
    type TaskWhen,
} from './task-ui';
import { useTaskCommands } from './use-task-commands';

type TaskView = 'list' | 'board';

type TaskLocation = { when: TaskWhen; view: TaskView; task: string | null };

interface Props {
    initial: CrmPage<CrmTaskRow>;
    /** The API path the server read `initial` with. */
    initialPath: string;
    /** The view, the list and the open task the URL named when the server rendered. */
    initialLocation: TaskLocation;
    /** The toolbar filter the URL named (`who`), absent for mine. */
    initialFilters: Record<string, string>;
    /** Holds `crm.accounts_manage`: may add a task. */
    mayCreate: boolean;
    /** Holds `crm.team_manage`: may give a task to anyone. */
    mayAssign: boolean;
}

const RECORD_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** What the URL says about the view, the list and the open task. */
function readLocation(): TaskLocation {
    const params = new URLSearchParams(window.location.search);
    const task = params.get('task');
    return {
        when: taskWhenOf(params.get('when')),
        view: params.get('view') === 'board' ? 'board' : 'list',
        task: task && RECORD_ID.test(task) ? task : null,
    };
}

/** Writes them back, leaving the toolbar filter's own parameter to the filter. My day, a list and no task leave the URL bare. */
function writeLocation(next: TaskLocation): void {
    const url = new URL(window.location.href);
    if (next.when !== 'today') url.searchParams.set('when', next.when);
    else url.searchParams.delete('when');
    if (next.view === 'board') url.searchParams.set('view', 'board');
    else url.searchParams.delete('view');
    if (next.task) url.searchParams.set('task', next.task);
    else url.searchParams.delete('task');
    window.history.replaceState(window.history.state, '', url.toString());
}

/** One filter definition for the provider and the toolbar, so the two cannot drift. */
function useFilterDefs() {
    const t = useCrmT();
    const tGroup = useTranslations('common.filterGroups');
    const { tenantSlug, userId } = useTenantContext();
    const roster = useTenantMembers(tenantSlug);
    return useMemo(
        () =>
            buildCrmTaskFilters(
                t,
                (k) => tGroup(k as Parameters<typeof tGroup>[0]),
                (roster.data ?? []).filter((m) => m.id !== userId).map((m) => ({ id: m.id, name: m.name?.trim() || m.email || m.id })),
            ),
        [t, tGroup, roster.data, userId],
    );
}

export function TasksClient(props: Props) {
    const filters = useFilterDefs();
    const filterCtx = useFilterContext(filters, [...CRM_TASK_FILTER_KEYS], { serverFilters: props.initialFilters });
    return (
        <FilterProvider value={filterCtx}>
            <TasksInner {...props} filterDefs={filters} />
        </FilterProvider>
    );
}

function TasksInner({ initial, initialPath, initialLocation, mayCreate, mayAssign, filterDefs }: Props & { filterDefs: ReturnType<typeof useFilterDefs> }) {
    const t = useCrmT();
    const assigneeName = useMemberName(t('crm.common.unknownMember'));
    const { state } = useFilters();

    const [location, setLocation] = useState<TaskLocation>(initialLocation);
    const [refreshToken, setRefreshToken] = useState(0);
    const [creating, setCreating] = useState(false);

    useEffect(() => {
        const sync = () => setLocation(readLocation());
        window.addEventListener('popstate', sync);
        return () => window.removeEventListener('popstate', sync);
    }, []);
    const go = useCallback((next: TaskLocation) => {
        writeLocation(next);
        setLocation(next);
    }, []);

    const query: TaskListQuery = useMemo(() => ({ when: location.when, who: taskWhoOf(state.who?.[0]) }), [location.when, state.who]);

    // One read for the list and the board: the same pages under the same key.
    const path = taskListPath(query);
    const pageAfter = useCallback((cursor: string) => taskListPath(query, cursor), [query]);
    const list = useCrmList<CrmTaskRow>(path, pageAfter, { path: initialPath, page: initial });

    const { reload } = list;
    const onSettled = useCallback(() => {
        reload();
        setRefreshToken((n) => n + 1);
    }, [reload]);
    const commands = useTaskCommands({ onSettled });

    const openTask = useCallback((id: string) => go({ ...location, task: id }), [go, location]);

    const { setColumnVisibility, columnVisibility, orderColumns, dropdown: columnsDropdown } = useColumnsDropdown({
        storageKey: 'inflect:col-vis:crm-tasks',
        columns: [
            { id: 'title', label: t('crm.tasks.colTitle'), alwaysVisible: true },
            { id: 'status', label: t('crm.tasks.colStatus') },
            { id: 'due', label: t('crm.tasks.colDue') },
            { id: 'assignee', label: t('crm.tasks.colAssignee') },
        ],
    });

    const columns = useMemo(
        () =>
            orderColumns(createColumns<CrmTaskRow>([
                {
                    id: 'title',
                    header: t('crm.tasks.colTitle'),
                    accessorFn: (r) => r.title,
                    cell: ({ row }) => (
                        <span className="flex flex-col">
                            <span className="font-medium text-content-default">{row.original.title}</span>
                            <span className="text-xs text-content-muted">{row.original.accountName}</span>
                        </span>
                    ),
                },
                {
                    id: 'status',
                    header: t('crm.tasks.colStatus'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={TASK_STATUS_VARIANT[row.original.status]}>{t(`crm.tasks.status.${row.original.status}`)}</StatusBadge>
                    ),
                },
                {
                    id: 'due',
                    header: t('crm.tasks.colDue'),
                    accessorFn: (r) => r.dueAt ?? '',
                    cell: ({ row }) => <TaskDue task={row.original} />,
                },
                {
                    id: 'assignee',
                    header: t('crm.tasks.colAssignee'),
                    accessorFn: (r) => r.assigneeUserId ?? '',
                    cell: ({ row }) => (
                        <span className="text-content-muted">{assigneeName(row.original.assigneeUserId) ?? t('crm.tasks.unassigned')}</span>
                    ),
                },
            ])),
        [t, assigneeName, orderColumns],
    );

    const glyphLabel = (icon: ReactNode, text: string) => (
        <span className="flex items-center gap-1.5">
            {icon}
            <span>{text}</span>
        </span>
    );

    const emptyState = <EmptyState icon={BulletList} title={t(`crm.tasks.empty.${query.when}.title`)} description={t(`crm.tasks.empty.${query.when}.desc`)} />;

    return (
        <ListPageShell>
            <ListPageShell.Header>
                <PageHeader
                    title={t('crm.tasks.title')}
                    description={t('crm.tasks.description')}
                    actions={
                        mayCreate ? (
                            <Button variant="secondary" icon={<Plus />} onClick={() => setCreating(true)} id="crm-task-new">
                                {t('crm.tasks.newTask')}
                            </Button>
                        ) : undefined
                    }
                    data-testid="entity-list-header"
                />
            </ListPageShell.Header>

            <ListPageShell.Filters className="space-y-default">
                <ToggleGroup
                    size="sm"
                    ariaLabel={t('crm.tasks.when.label')}
                    selected={location.when}
                    selectAction={(value) => go({ ...location, when: taskWhenOf(value) })}
                    options={TASK_WHEN_VALUES.map((value) => ({ value, id: `crm-tasks-when-${value}`, label: t(`crm.tasks.when.${value}`) }))}
                />
                <FilterToolbar
                    filters={filterDefs}
                    actions={
                        <span className="flex items-center gap-compact">
                            <ToggleGroup
                                size="sm"
                                ariaLabel={t('crm.tasks.view.label')}
                                selected={location.view}
                                selectAction={(value) => go({ ...location, view: value === 'board' ? 'board' : 'list' })}
                                options={[
                                    { value: 'list', id: 'crm-tasks-view-list', label: glyphLabel(<List className="size-3.5" aria-hidden="true" />, t('crm.tasks.view.list')) },
                                    { value: 'board', id: 'crm-tasks-view-board', label: glyphLabel(<Columns3 className="size-3.5" aria-hidden="true" />, t('crm.tasks.view.board')) },
                                ]}
                            />
                            {location.view === 'list' && columnsDropdown}
                        </span>
                    }
                />
                {list.failed && (
                    <InlineNotice variant="error" id="crm-tasks-error">
                        {t('crm.common.loadFailed')}
                    </InlineNotice>
                )}
            </ListPageShell.Filters>

            <ListPageShell.Body>
                {location.view === 'board' ? (
                    <div className="md:min-h-0 md:flex-1 md:overflow-auto" role="region" tabIndex={0} aria-label={t('crm.tasks.view.board')}>
                        {list.rows.length === 0 && !list.failed ? (
                            emptyState
                        ) : (
                            <TaskBoard
                                tasks={list.rows}
                                partial={list.hasMore}
                                selectedId={location.task}
                                assigneeName={assigneeName}
                                commands={commands}
                                onOpen={openTask}
                            />
                        )}
                        <LoadMoreFooter list={list} id="crm-tasks-more" />
                    </div>
                ) : (
                    <div className="md:flex md:min-h-0 md:flex-1 md:flex-col">
                        <DataTable<CrmTaskRow>
                            fillBody
                            data={list.rows}
                            columns={columns}
                            getRowId={(r) => r.id}
                            onRowClick={(row) => openTask(row.original.id)}
                            selectionEnabled={false}
                            columnVisibility={columnVisibility}
                            onColumnVisibilityChange={setColumnVisibility}
                            data-testid="crm-tasks-table"
                            resourceName={(plural) => (plural ? t('crm.tasks.resourcePlural') : t('crm.tasks.resourceSingular'))}
                            emptyState={emptyState}
                        />
                        <LoadMoreFooter list={list} id="crm-tasks-more" />
                    </div>
                )}
            </ListPageShell.Body>

            {location.task && (
                <TaskSheet
                    taskId={location.task}
                    refreshToken={refreshToken}
                    mayAssign={mayAssign}
                    assigneeName={assigneeName}
                    commands={commands}
                    onClose={() => go({ ...location, task: null })}
                />
            )}
            <TaskFormModal
                open={creating}
                mayAssign={mayAssign}
                onClose={() => setCreating(false)}
                onDone={(saved) => {
                    setCreating(false);
                    onSettled();
                    openTask(saved.id);
                }}
            />
        </ListPageShell>
    );
}
