'use client';

/**
 * The Workload page (Islestone module A21c; Islestone's
 * `components/workload/WorkloadView.tsx`, sub-phase 3.5, same licensor; its
 * owner decisions 284 to 299): "My capacity and time off" for the signed-in
 * person (their capacity in force and their time off as a month of dates, with
 * "Add time off"), then everyone's work by week against what they can work:
 * allocated hours, over-capacity weeks flagged, what could not be placed at
 * each row's end, and the work assigned to nobody as its own row. The filters
 * narrow the people (decision 297); a cell opens the week's items in a sheet,
 * each opening the item's own sheet; an over-capacity week's ways to rebalance
 * open the assign picker or the timeline's "Change dates".
 *
 * What it offers is `workloadAffordances` and the options the server read;
 * nothing here asks a role or a key.
 */
import { CalendarClock, Folder, ListChecks, UserCheck, Users } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { FilterToolbar } from '@/components/filters/FilterToolbar';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { useHiddenDates } from '@/components/pm/work-items/data/use-field-sets';
import { memberLabel, useMembers } from '@/components/pm/work-items/data/use-work-config';
import { Button } from '@/components/ui/button';
import { FilterProvider, createFilterDefs, parseUrlToFilterState, useFilterContext, useFilters, type FilterDefInput, type FilterType } from '@/components/ui/filter';
import { ApiClientError } from '@/lib/pm/data/api-client';
import { addDays, weekStartOf } from '@/lib/pm/time/week';
import { WORKLOAD_LIMITS } from '@/lib/pm/workload/time-off';
import type { WorkloadAffordances, WorkloadRebalanceItem } from '@/lib/pm/workload/types';
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDate, formatDateRange } from '@inflect/ui/lib/format-date';

import type { RebalanceAssignRequest } from './RebalanceAssign';
import { TimeOffCalendar } from './TimeOffCalendar';
import { useHoursText } from './use-hours-text';
import { useMemberCapacity, useWorkload, type WorkloadFilters } from './use-workload';
import { WorkloadCellSheet, type OpenWorkloadCell } from './WorkloadCellSheet';
import { WorkloadGrid } from './WorkloadGrid';
import { workloadRows } from './workload-model';

// `WorkloadCellSheet` is a static import on purpose. It draws the shared table, and this page already
// loads some of the table's modules; loaded on demand, its chunk held the table without them, webpack
// cut the table's shared chunk in two for every page that uses it, and pages outside this module paid
// (org initiatives +11 KB, risk detail +7 KB of First Load JS).
const RebalanceAssign = dynamic(() => import('./RebalanceAssign').then((m) => m.RebalanceAssign), { ssr: false });
const ChangeDatesFromProject = dynamic(() => import('@/components/pm/work-items/timeline/ChangeDatesFromProject').then((m) => m.ChangeDatesFromProject), { ssr: false });
const WorkItemSheet = dynamic(() => import('@/components/pm/work-items/WorkItemSheet').then((m) => m.WorkItemSheet), { ssr: false });

const WEEKS = WORKLOAD_LIMITS.weeksDefault;

type NamedOption = { id: string; name: string };

/** The filters' options, read on the server. */
export interface WorkloadPageOptions {
    projects: readonly NamedOption[];
    teams: readonly NamedOption[];
    recipientLists: readonly NamedOption[];
    /** Whether the caller reads work items: the item sheet, the ways to rebalance, and the people filter. */
    readsItems: boolean;
}

export interface WorkloadViewProps {
    affordances: WorkloadAffordances;
    userId: string;
    /** Today in the workspace calendar's zone. */
    today: string;
    options: WorkloadPageOptions;
    /** The page's address filters. */
    serverFilters?: Record<string, string>;
}

function useWorkloadFilterDefs({ projects, teams, recipientLists, readsItems }: WorkloadPageOptions) {
    const tFilters = useTranslations('modules.pm.workload.filters');
    const { members } = useMembers(readsItems);
    return useMemo(() => {
        const oneOf = (options: readonly NamedOption[]) => options.map((o) => ({ value: o.id, label: o.name }));
        const input: Record<string, FilterDefInput> = {
            ...(readsItems ? { userId: { label: tFilters('people'), icon: UserCheck, multiple: true, options: members.map((m) => ({ value: m.id, label: memberLabel(m) ?? m.id })) } } : {}),
            ...(projects.length > 0 ? { projectId: { label: tFilters('project'), icon: Folder, singleSelect: true, options: oneOf(projects) } } : {}),
            ...(teams.length > 0 ? { teamId: { label: tFilters('team'), icon: Users, singleSelect: true, options: oneOf(teams) } } : {}),
            ...(recipientLists.length > 0 ? { recipientListId: { label: tFilters('recipientList'), icon: ListChecks, singleSelect: true, options: oneOf(recipientLists) } } : {}),
            over: { label: tFilters('over'), icon: CalendarClock, singleSelect: true, options: [{ value: 'true', label: tFilters('overOnly') }] },
        };
        return createFilterDefs(input);
    }, [members, projects, readsItems, recipientLists, tFilters, teams]);
}

export function WorkloadView({ serverFilters, ...props }: WorkloadViewProps) {
    const defs = useWorkloadFilterDefs(props.options);
    // From the page's own address, never `window.location`: on a client-side navigation (My Work's line opens this
    // page filtered to the person) that may still hold the address left (Islestone's issue #126).
    const filterCtx = useFilterContext(defs.filters, defs.filterKeys, { initialState: parseUrlToFilterState(new URLSearchParams(serverFilters), defs.filterKeys) });
    return (
        <FilterProvider value={filterCtx}>
            <WorkloadBody {...props} filterDefs={defs.filters} />
        </FilterProvider>
    );
}

function WorkloadBody({ affordances, userId, today, options, filterDefs }: Omit<WorkloadViewProps, 'serverFilters'> & { filterDefs: FilterType[] }) {
    const t = useTranslations('modules.pm.workload');
    return (
        <DashboardLayout header={{ title: t('title'), description: t('description') }} data-testid="pm-workload">
            <section aria-labelledby="pm-workload-mine-heading" className="space-y-default">
                <Heading level={2} id="pm-workload-mine-heading">
                    {t('mine.heading')}
                </Heading>
                <MyCapacity userId={userId} />
                <TimeOffCalendar personId={userId} today={today} canWrite={affordances.recordOwnTimeOff} idPrefix="pm-my-time-off" />
            </section>
            <WeeksSection today={today} options={options} filterDefs={filterDefs} />
        </DashboardLayout>
    );
}

function MyCapacity({ userId }: { userId: string }) {
    const tMine = useTranslations('modules.pm.workload.mine');
    const hours = useHoursText();
    const { data, error } = useMemberCapacity(userId);
    if (error) {
        return (
            <p role="alert" className="text-sm text-content-error">
                {tMine('loadFailed')}
            </p>
        );
    }
    if (!data) return null;
    // Newest first: the first in force by this week, the last still to come.
    const inForce = data.rows.find((r) => r.effectiveFrom <= data.currentWeek);
    const next = data.rows.filter((r) => r.effectiveFrom > data.currentWeek).at(-1);
    return (
        <div className="space-y-tight text-sm" data-testid="pm-my-capacity">
            <p>
                {inForce
                    ? tMine(inForce.calendarTeamId ? 'capacityTeamCalendar' : 'capacityWorkspaceCalendar', { hours: hours(inForce.weeklyMinutes) })
                    : tMine('capacityDefault', { hours: hours(data.defaultWeeklyMinutes) })}
            </p>
            {next && <p className="text-content-muted">{tMine('next', { hours: hours(next.weeklyMinutes), date: formatDate(next.effectiveFrom) })}</p>}
        </div>
    );
}

/** "Move dates" from the ways to rebalance: the timeline's own "Change dates" over the item's project, with the dates found. */
function RebalanceMoveDates({ item, onDone, onOpen }: { item: WorkloadRebalanceItem; onDone: () => void; onOpen: (id: string) => void }) {
    const hiddenDates = useHiddenDates();
    const to = item.moveTo!;
    // The server offered the move only to a caller who may change dates; the timeline asks `editableRows` again.
    return <ChangeDatesFromProject item={item} proposed={() => ({ startDate: to.startDate, dueDate: to.dueDate })} canEdit hiddenDates={hiddenDates} onDone={onDone} onOpen={onOpen} />;
}

function WeeksSection({ today, options, filterDefs }: { today: string; options: WorkloadPageOptions; filterDefs: FilterType[] }) {
    const tGrid = useTranslations('modules.pm.workload.grid');
    const { state } = useFilters();
    const filters = useMemo<WorkloadFilters>(
        () => ({
            userId: state.userId?.slice(0, WORKLOAD_LIMITS.peopleFilterMax).join(',') || undefined,
            projectId: state.projectId?.[0],
            teamId: state.teamId?.[0],
            recipientListId: state.recipientListId?.[0],
            over: state.over?.includes('true') || undefined,
        }),
        [state],
    );
    const filtered = Object.values(filters).some(Boolean);
    /** `null`: the current week, which the server works out. */
    const [from, setFrom] = useState<string | null>(null);
    const { data, error, isLoading } = useWorkload(from, WEEKS, filters);
    const thisWeek = weekStartOf(data?.today ?? today);
    const first = from ?? thisWeek;
    const goBack = () => {
        const target = addDays(first, -7 * WEEKS);
        setFrom(target > thisWeek ? target : null);
    };
    const range = formatDateRange(first, addDays(first, 7 * WEEKS - 1));
    const rows = useMemo(() => (data ? workloadRows(data, { unnamed: tGrid('unnamed'), unassigned: tGrid('unassigned') }) : []), [data, tGrid]);
    // The share the answer reports is the filter's it was read with: the project's, else the team's.
    const shareScope = data?.filters.projectId
        ? (options.projects.find((p) => p.id === data.filters.projectId)?.name ?? tGrid('thisProject'))
        : data?.filters.teamId
          ? (options.teams.find((x) => x.id === data.filters.teamId)?.name ?? tGrid('thisTeam'))
          : null;

    const [cell, setCell] = useState<OpenWorkloadCell | null>(null);
    const [itemId, setItemId] = useState<string | null>(null);
    const [assigning, setAssigning] = useState<RebalanceAssignRequest | null>(null);
    const [moving, setMoving] = useState<WorkloadRebalanceItem | null>(null);

    return (
        <section aria-labelledby="pm-workload-grid-heading" className="space-y-default">
            <div className="flex flex-wrap items-center gap-tight">
                <Heading level={2} id="pm-workload-grid-heading" className="mr-auto">
                    {tGrid('heading')}
                </Heading>
                <Button variant="secondary" size="sm" text={tGrid('previous')} disabled={from === null} onClick={goBack} />
                <Button variant="secondary" size="sm" text={tGrid('thisWeek')} disabled={from === null} onClick={() => setFrom(null)} />
                <Button variant="secondary" size="sm" text={tGrid('next')} onClick={() => setFrom(addDays(first, 7 * WEEKS))} />
            </div>
            <FilterToolbar filters={filterDefs} />
            <p className="text-sm text-content-muted" data-testid="pm-workload-range">
                {range}
            </p>
            {error && (
                <p role="alert" className="text-sm text-content-error">
                    {error instanceof ApiClientError && error.status === 422 ? tGrid('tooLarge') : tGrid('loadFailed')}
                </p>
            )}
            {isLoading && !data && (
                <p className="text-sm text-content-muted" aria-busy="true">
                    {tGrid('loading')}
                </p>
            )}
            {data && !data.timeSpentCounted && <p className="text-xs text-content-muted">{tGrid('timeSpentNotCounted')}</p>}
            {data && rows.length === 0 && <p className="text-sm text-content-muted">{filtered ? tGrid('filteredEmpty') : tGrid('empty')}</p>}
            {data && rows.length > 0 && (
                <WorkloadGrid
                    weeks={data.weeks}
                    rows={rows}
                    rangeLabel={range}
                    shareScope={shareScope}
                    onOpenCell={(row, c) => setCell({ userId: row.userId, week: c.week, name: row.name, unassigned: row.unassigned })}
                />
            )}

            {cell && (
                <WorkloadCellSheet
                    cell={cell}
                    onClose={() => setCell(null)}
                    onOpenItem={options.readsItems ? setItemId : undefined}
                    onAssign={options.readsItems ? (item, assignee) => setAssigning({ item, userId: assignee }) : undefined}
                    onMoveDates={options.readsItems ? setMoving : undefined}
                />
            )}
            {assigning && <RebalanceAssign request={assigning} onDone={() => setAssigning(null)} />}
            {moving && <RebalanceMoveDates item={moving} onDone={() => setMoving(null)} onOpen={setItemId} />}
            {itemId && <WorkItemSheet workItemId={itemId} onClose={() => setItemId(null)} onOpenItem={(r) => setItemId(r.id)} />}
        </section>
    );
}
