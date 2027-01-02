'use client';

/**
 * Why a PM work item exists, as a breadcrumb above its title (Islestone module
 * A16c; Islestone's `detail/AncestryBreadcrumb.tsx`, same licensor, its owner
 * decisions 211 and 220): "Goal › Initiative › Project › parents", and, when
 * the item names a goal of its own that is not already on that path, a second
 * line, "Also serves: Goal › Goal". Levels the reader may not see are counted,
 * never named. Each goal and the initiative link to their pages (A16d). Read
 * from `GET /pm/work-items/:id/ancestry`; never a description.
 */
import { useTranslations } from 'next-intl';

import { TextLink } from '@/components/pm/links';
import { TextButton } from '@/components/ui/text-link';
import { ROADMAP_PAGES } from '@/lib/pm/goals/paths';
import type { AncestryGoal, WorkItemAncestry } from '@/lib/pm/goals/types';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { ProjectName } from '../../projects/access/PrivateMark';
import { useWorkConfig } from '../data/use-work-config';
import { useWorkItemAncestry } from '../data/use-work-item-collab';

function GoalTrail({ goals, archivedLabel }: { goals: readonly AncestryGoal[]; archivedLabel: string }) {
    const tenantHref = useTenantHref();
    return (
        <>
            {goals.map((g, n) => (
                <span key={g.id}>
                    {n > 0 && <span aria-hidden="true"> › </span>}
                    <TextLink href={tenantHref(ROADMAP_PAGES.goal(g.id))} tone="muted">
                        {g.title}
                    </TextLink>
                    {g.archived && <span className="text-content-subtle"> ({archivedLabel})</span>}
                </span>
            ))}
        </>
    );
}

/** Should the item's own goal chain be shown on a second line (it ends on a goal the path does not hold)? */
export function showsDirectLine(a: Pick<WorkItemAncestry, 'goals' | 'directGoals'>): boolean {
    if (!a.directGoals || a.directGoals.length === 0) return false;
    const own = a.directGoals[a.directGoals.length - 1]!;
    return !a.goals.some((g) => g.id === own.id);
}

export function AncestryBreadcrumb({ workItemId, onOpenItem }: { workItemId: string; onOpenItem: (target: { id: string; key: string }) => void }) {
    const tAncestry = useTranslations('modules.pm.workItems.ancestry');
    const tenantHref = useTenantHref();
    const { projectById } = useWorkConfig();
    const { data } = useWorkItemAncestry(workItemId);
    if (!data) return null;
    const hasPath = data.goals.length > 0 || data.initiative !== null || data.parents.length > 0;
    const direct = showsDirectLine(data);
    if (!hasPath && !direct && data.hiddenLevels === 0) return null;
    const archived = tAncestry('archived');
    return (
        <nav aria-label={tAncestry('label')} className="space-y-tight text-xs text-content-muted">
            <p>
                {data.goals.length > 0 && (
                    <>
                        <GoalTrail goals={data.goals} archivedLabel={archived} />
                        <span aria-hidden="true"> › </span>
                    </>
                )}
                {data.initiative && (
                    <>
                        <TextLink href={tenantHref(ROADMAP_PAGES.initiative(data.initiative.id))} tone="muted">
                            {data.initiative.name}
                        </TextLink>
                        {data.initiative.archived && <span className="text-content-subtle"> ({archived})</span>}
                        <span aria-hidden="true"> › </span>
                    </>
                )}
                <ProjectName isPrivate={projectById.get(data.project.id)?.isPrivate}>{data.project.name}</ProjectName>
                {data.parents.map((p) => (
                    <span key={p.id}>
                        <span aria-hidden="true"> › </span>
                        <TextButton tone="underline" onClick={() => onOpenItem(p)}>
                            {p.key}
                        </TextButton>
                    </span>
                ))}
                {data.hiddenLevels > 0 && <span className="text-content-subtle"> · {tAncestry('hidden', { count: data.hiddenLevels })}</span>}
            </p>
            {direct && (
                <p>
                    <span>{tAncestry('alsoServes')} </span>
                    <GoalTrail goals={data.directGoals ?? []} archivedLabel={archived} />
                </p>
            )}
        </nav>
    );
}
