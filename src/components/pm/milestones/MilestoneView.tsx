'use client';

/**
 * One PM milestone's page (Islestone module A7b; Islestone's
 * `components/milestones/MilestoneView.tsx`, same licensor): its due date and
 * progress, why it is late when it is (7.5a), the forecast of its open items
 * (A23c), and its work items in the shared
 * list and board (`WorkItemsView` scoped to the project and the milestone,
 * so writes flow through the one cache and an item whose milestone changes
 * leaves or joins this list). A viewer the server offers `manageMilestones`
 * may rename it, change its date, and delete it (through the undo toast,
 * back to the project's milestones).
 */
import { useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { useIsGuest } from '@/components/guest/guest-view';
import { ForecastSection } from '@/components/pm/analytics/forecast';
import { ProjectName } from '@/components/pm/projects/access/PrivateMark';
import { WorkItemsView } from '@/components/pm/work-items/WorkItemsView';
import { Button } from '@/components/ui/button';
import { formatDate } from '@inflect/ui/lib/format-date';
import { percentDone } from '@/app-layer/domain/pm/progress';
import { useTenantHref } from '@/lib/tenant-context-provider';
import type { MilestoneAffordances, MilestoneData, SavedViewAffordances } from '@/lib/pm/work-items/types';

import { MilestoneDialog } from './MilestoneDialog';
import { MilestoneProgressBar } from './MilestonesView';
import { useMilestones, useMilestoneWrites } from './use-milestones';

/** Read after the page, over the whole project's timeline, and shown only when there is something to say (7.5a). */
const WhyLatePanel = dynamic(() => import('@/components/pm/why-late/WhyLatePanel').then((m) => m.WhyLatePanel), { ssr: false });

function Stat({ label, value, extra }: { label: string; value: string | number; extra?: string }) {
    return (
        <div>
            <dt className="text-xs text-content-muted">{label}</dt>
            <dd className="text-lg font-semibold tabular-nums text-content-emphasis">
                {value}
                {extra && <span className="ml-2 text-sm font-medium text-content-error">{extra}</span>}
            </dd>
        </div>
    );
}

function MilestoneSummary({ milestone, projectId, milestonesHref, editable }: { milestone: MilestoneData; projectId: string; milestonesHref: string; editable: boolean }) {
    const tSummary = useTranslations('modules.pm.milestones');
    const router = useRouter();
    const writes = useMilestoneWrites(projectId);
    const [editing, setEditing] = useState(false);
    return (
        <div className="space-y-default" data-testid="pm-milestone-summary">
            <div className="flex flex-wrap items-start justify-between gap-default">
                <dl className="grid grid-cols-2 gap-default sm:flex" aria-label={tSummary('stats.label')}>
                    <Stat label={tSummary('stats.dueDate')} value={formatDate(milestone.dueDate, tSummary('noDueDate'))} extra={milestone.late ? tSummary('late') : undefined} />
                    <Stat label={tSummary('stats.scope')} value={milestone.progress.scope} />
                    <Stat label={tSummary('stats.done')} value={milestone.progress.done} />
                    <Stat label={tSummary('stats.percent')} value={`${percentDone(milestone.progress)}%`} />
                </dl>
                {editable && (
                    <div className="flex items-center gap-tight">
                        <Button variant="secondary" text={tSummary('edit')} onClick={() => setEditing(true)} />
                        <Button
                            variant="ghost"
                            text={tSummary('delete')}
                            onClick={() => {
                                writes.remove(milestone);
                                router.push(milestonesHref);
                            }}
                        />
                    </div>
                )}
            </div>
            <MilestoneProgressBar milestone={milestone} />
            {editable && <MilestoneDialog open={editing} onOpenChange={setEditing} projectId={projectId} milestone={milestone} />}
        </div>
    );
}

export function MilestoneView({
    project,
    initialMilestone,
    affordances,
    savedViews,
    forecast = false,
    back,
}: {
    project: { id: string; teamId: string; name: string; keyPrefix: string; isPrivate?: boolean; archived: boolean };
    initialMilestone: MilestoneData;
    affordances: MilestoneAffordances;
    savedViews: SavedViewAffordances | null;
    /** The forecast of the milestone's open items (A23c; `mayViewAnalytics`, asked on the server). */
    forecast?: boolean;
    /** The page's back affordance (a milestone goes back to its project's milestones). */
    back?: { smart: true };
}) {
    const tView = useTranslations('modules.pm.milestones');
    const tenantHref = useTenantHref();
    // The project's list is the one read the milestone pages share.
    const { data } = useMilestones(project.id);
    const milestone = data?.find((m) => m.id === initialMilestone.id) ?? initialMilestone;
    const guest = useIsGuest();
    const asksWhyLate = !guest && !project.archived && milestone.dueDate !== null && milestone.progress.done < milestone.progress.scope;
    return (
        <WorkItemsView
            scope={{ projectId: project.id, teamId: project.teamId, milestoneId: milestone.id }}
            title={milestone.name}
            description={<ProjectName isPrivate={project.isPrivate}>{tView('subtitle', { project: project.name })}</ProjectName>}
            viewKey={`milestone:${milestone.id}`}
            back={back}
            savedViews={savedViews}
            summary={
                <div className="space-y-default">
                    <MilestoneSummary
                        milestone={milestone}
                        projectId={project.id}
                        milestonesHref={tenantHref(`/pm/projects/${encodeURIComponent(project.keyPrefix)}/milestones`)}
                        editable={affordances.manageMilestones && !project.archived}
                    />
                    {asksWhyLate && (
                        <WhyLatePanel
                            about={{ kind: 'MILESTONE', projectId: project.id, milestoneId: milestone.id }}
                            stamp={[milestone.dueDate, milestone.progress.scope, milestone.progress.done].join('|')}
                        />
                    )}
                    {forecast && !project.archived && <ForecastSection filters={{ projectId: project.id, milestoneId: milestone.id }} compact />}
                </div>
            }
        />
    );
}
