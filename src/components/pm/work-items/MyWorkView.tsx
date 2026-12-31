'use client';

/**
 * My Work, the PM module's home (Islestone module A3d; Islestone's
 * `MyWorkView.tsx`, same licensor). Six sections over the shared list query,
 * and a seventh above them while an agent waits for the person's answer; one
 * filter toolbar for all of them, the create dialog and the detail sheet.
 *
 *   -. An agent asks you — `agentAsks=me` (6.3b; the server reads the caller:
 *                        items whose agent waits for an answer, assigned to
 *                        them or handed over by them), the oldest question
 *                        first; not shown while it holds nothing
 *   0. To review       — `reviewerId=me` (A13d; the server reads the caller:
 *                        items whose open review step still asks them, not
 *                        yet answered)
 *   1. Assigned to me  — `assigneeId=<me>`
 *   2. Waiting on me   — `waitingOnId=me` (A12a, decision 849; the server
 *                        reads the caller; open items only, by A10a's CHECK)
 *   3. Created by me   — `createdById=<me>`
 *   4. Watching        — `watching=me` (the server reads the caller)
 *   5. Due soon        — `assigneeId=<me>&due=soon`: open, overdue or due
 *                        within `DUE_SOON_DAYS` (the server's window)
 *
 * An item may sit in several sections. Each section is a `useWorkItemList`
 * read (so a write anywhere places the row here too), with its count of
 * loaded rows ("N+" while more pages exist), an empty state and an explicit
 * "Load more": stacked sections would keep pushing the next one away under
 * load-on-scroll. Closed categories are hidden unless the category filter
 * names some. Sections are lists only; the board is the work-item pages'.
 * Above the sections, the person's load in one line (`MyWorkloadLine`, A21c).
 * Above everything, for a person who is not past them, the workspace's first
 * steps (`FirstStepsCard`, 8.2), loaded only for them.
 */
import { Plus, Settings } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useId, useMemo, useState } from 'react';

import { useCreateQueryParam } from '@inflect/ui/components/ui/hooks/use-create-query-param';
import { Heading } from '@inflect/ui/components/ui/typography';
import { OPEN_CATEGORIES } from '@/app-layer/domain/pm/workflow-state';
import { DUE_SOON_DAYS } from '@/app-layer/domain/pm/work-item-due';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { FilterToolbar } from '@/components/filters/FilterToolbar';
import Link from '@/components/pm/links';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { FilterProvider } from '@/components/ui/filter';
import { DataTable } from '@/components/ui/table';
import type { FirstStepsData } from '@/lib/pm/first-steps/types';
import { QUESTION_ORDER } from '@/lib/pm/work-items/list-sorts';
import type { WorkItemRow } from '@/lib/pm/work-items/types';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { SendFeedback } from '../feedback/SendFeedback';
import type { WorkItemListFilters } from './data/list-filters';
import { useWorkConfig } from './data/use-work-config';
import { RecentMatchesNote } from './RecentMatchesNote';
import { useWorkItemList } from './data/use-work-item-list';
import { NewWorkItemModal } from './NewWorkItemModal';
import { useWorkItemColumns } from './use-work-item-columns';
import { useListFiltersFromContext, useWorkItemFilterContext } from './use-work-item-filter-context';
import { WorkItemSheet } from './WorkItemSheet';

const MyWorkloadLine = dynamic(() => import('../workload/MyWorkloadLine').then((m) => m.MyWorkloadLine), { ssr: false });
const FirstStepsCard = dynamic(() => import('../first-steps/FirstStepsCard').then((m) => m.FirstStepsCard));

/** Rows per page in each section. */
export const MY_WORK_PAGE_SIZE = 25;

export type MyWorkSectionId = 'agentAsks' | 'toReview' | 'assigned' | 'waitingOn' | 'created' | 'watching' | 'dueSoon';

/** Each section's fixed filters for the person `userId`. */
export function myWorkSectionFilters(userId: string): Record<MyWorkSectionId, WorkItemListFilters> {
    return {
        agentAsks: { agentAsks: 'me', order: QUESTION_ORDER },
        toReview: { reviewerId: 'me' },
        assigned: { assigneeId: userId },
        waitingOn: { waitingOnId: 'me' },
        created: { createdById: userId },
        watching: { watching: 'me' },
        dueSoon: { assigneeId: userId, due: 'soon' },
    };
}

/** An agent that stands still until it is answered, then "To review": the person's move on someone else's work. */
const SECTION_ORDER: readonly MyWorkSectionId[] = ['agentAsks', 'toReview', 'assigned', 'waitingOn', 'created', 'watching', 'dueSoon'];

/** The filter scope: My Work fixes the person, so no assignee facet. */
const FILTER_SCOPE = { fixedAssignee: true } as const;

export interface MyWorkViewProps {
    /** The signed-in member, from the server page's context. */
    userId: string;
    title: string;
    description: string;
    /** The filters the server page read from the address. */
    serverFilters?: Record<string, string>;
    /** The person's load, this week and next (A21c), for a holder of `pm_workload.view` (asked on the server). */
    showWorkload?: boolean;
    /**
     * The module's settings, for a holder of `pm_admin.view` (asked on the
     * server): a module Admin may hold an inflect role the console landing
     * refuses, so the module's home links its section (decision 822).
     */
    settingsHref?: string;
    /** The form "Send feedback" opens (9.1); absent, no button. */
    feedbackHref?: string;
    /** The workspace's first steps for this person (8.2); absent once they are past them. */
    firstSteps?: FirstStepsData | null;
    /** For the first steps' project dialog: the module's Teams settings, for a holder of `pm_admin.view`. */
    teamsHref?: string;
    /** For the same dialog: this person may read goals. */
    offerInitiative?: boolean;
}

export function MyWorkView(props: MyWorkViewProps) {
    const { filterCtx, filterDefs } = useWorkItemFilterContext(FILTER_SCOPE, props.serverFilters);
    return (
        <FilterProvider value={filterCtx}>
            <MyWorkBody {...props} filterDefs={filterDefs} />
        </FilterProvider>
    );
}

function MyWorkBody({ userId, title, description, showWorkload, settingsHref, feedbackHref, firstSteps, teamsHref, offerInitiative, filterDefs }: MyWorkViewProps & { filterDefs: ReturnType<typeof useWorkItemFilterContext>['filterDefs'] }) {
    const tMyWork = useTranslations('modules.pm.workItems');
    const { affordances: can, projects } = useWorkConfig();
    const router = useRouter();
    const tenantHref = useTenantHref();
    const [sheetId, setSheetId] = useState<string | null>(null);
    const [creating, setCreating] = useState(false);
    // The app's "New work item" shortcut (8.5) opens this page with the dialog up, where there is something to create in.
    useCreateQueryParam(() => setCreating(can.create && projects.some((p) => !p.archived)), tenantHref('/pm'));
    const fromContext = useListFiltersFromContext();

    // The person's filters, the closed categories hidden unless chosen, and the
    // manual order. The section's own filters are applied last, so they win (a
    // `due` facet never widens "Due soon").
    const shared = useMemo<WorkItemListFilters>(
        () => ({
            ...fromContext,
            stateCategory: fromContext.stateCategory || OPEN_CATEGORIES.join(','),
            order: 'manual',
        }),
        [fromContext],
    );
    const sectionFilters = useMemo(() => myWorkSectionFilters(userId), [userId]);

    return (
        <DashboardLayout
            header={{
                title,
                description,
                actions:
                    can.create || settingsHref || feedbackHref ? (
                        <div className="flex flex-wrap items-center gap-tight">
                            {feedbackHref && <SendFeedback href={feedbackHref} />}
                            {settingsHref && (
                                <Link id="pm-settings-link" href={settingsHref} className={buttonVariants({ variant: 'secondary' })}>
                                    <Settings className="size-4" aria-hidden />
                                    {tMyWork('myWork.settings')}
                                </Link>
                            )}
                            {can.create && (
                                <Button id="pm-new-work-item-btn" variant="primary" icon={<Plus className="size-4" aria-hidden />} text={tMyWork('list.create')} onClick={() => setCreating(true)} />
                            )}
                        </div>
                    ) : undefined,
            }}
            data-testid="pm-my-work"
        >
            {firstSteps && <FirstStepsCard data={firstSteps} hasProject={projects.some((p) => !p.archived && !p.sample)} onNewItem={() => setCreating(true)} teamsHref={teamsHref} offerInitiative={offerInitiative} />}
            <div className="space-y-tight">
                {showWorkload && <MyWorkloadLine userId={userId} />}
                <FilterToolbar filters={filterDefs} searchId="pm-my-work-search" searchPlaceholder={tMyWork('list.searchPlaceholder')} />
                {!fromContext.stateCategory && <p className="text-xs text-content-muted">{tMyWork('myWork.closedHidden')}</p>}
            </div>
            {SECTION_ORDER.map((id) => (
                <MyWorkSection key={id} id={id} filters={{ ...shared, ...sectionFilters[id] }} onOpen={(row) => setSheetId(row.id)} />
            ))}
            <WorkItemSheet workItemId={sheetId} onClose={() => setSheetId(null)} onOpenItem={(r) => setSheetId(r.id)} />
            <NewWorkItemModal
                open={creating}
                onOpenChange={setCreating}
                onCreated={(item) => {
                    setSheetId(item.id);
                    // The steps are the server page's; the lists place the item by themselves.
                    if (firstSteps) router.refresh();
                }}
            />
        </DashboardLayout>
    );
}

function MyWorkSection({ id, filters, onOpen }: { id: MyWorkSectionId; filters: WorkItemListFilters; onOpen: (row: WorkItemRow) => void }) {
    const tSection = useTranslations('modules.pm.workItems');
    const headingId = useId();
    // Every section shows where an item's review stands (A13d); an agent's question also names the agent.
    const columns = useWorkItemColumns({ review: true, delegate: id === 'agentAsks' });
    const list = useWorkItemList(filters, { limit: MY_WORK_PAGE_SIZE });
    const count = list.items.length;
    const days = { days: DUE_SOON_DAYS };
    const sectionTitle = tSection(`myWork.sections.${id}.title`);
    // Most people have no agent: this section is there only while one asks (6.3b).
    if (id === 'agentAsks' && count === 0 && !list.error) return null;

    return (
        <section aria-labelledby={headingId} className="space-y-tight" data-testid={`pm-my-work-${id}`}>
            <div className="flex flex-wrap items-baseline gap-tight">
                <Heading level={3} as="h2" id={headingId}>
                    {sectionTitle}
                </Heading>
                {!list.isLoading && !list.error && (
                    <span className="text-xs text-content-muted">
                        <span className="sr-only">{tSection('myWork.countHint')} </span>
                        {list.hasMore ? tSection('myWork.countMore', { count }) : tSection('myWork.count', { count })}
                    </span>
                )}
            </div>
            {id === 'agentAsks' && <p className="text-xs text-content-muted">{tSection('myWork.sections.agentAsks.description')}</p>}
            {id === 'toReview' && <p className="text-xs text-content-muted">{tSection('myWork.sections.toReview.description')}</p>}
            {id === 'dueSoon' && <p className="text-xs text-content-muted">{tSection('myWork.sections.dueSoon.description', days)}</p>}
            {list.contentMatchesBounded && <RecentMatchesNote />}
            <DataTable<WorkItemRow>
                data={list.items}
                columns={columns}
                loading={list.isLoading}
                error={list.error ? tSection('list.loadFailed') : undefined}
                getRowId={(r) => r.id}
                onRowClick={(row) => onOpen(row.original)}
                selectionEnabled={false}
                emptyState={tSection(`myWork.sections.${id}.empty`, days)}
                resourceName={(plural) => (plural ? tSection('list.resourcePlural') : tSection('list.resource'))}
                aria-label={tSection('myWork.tableOf', { section: sectionTitle })}
                data-testid={`pm-my-work-${id}-table`}
            />
            {list.hasMore && (
                <Button
                    variant="secondary"
                    size="sm"
                    text={tSection('list.loadMore')}
                    aria-label={tSection('myWork.loadMoreIn', { section: sectionTitle })}
                    loading={list.isLoadingMore}
                    onClick={list.loadMore}
                />
            )}
        </section>
    );
}
