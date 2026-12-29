/**
 * What the PM milestone pages read on the server (Islestone module A7b;
 * Islestone's `milestone-pages.server.ts`, same licensor): the request
 * context (`getTenantCtx`: membership, the workspace MFA gate and the module
 * gate the API asks), the project by its key from the view configuration the
 * shared list renders with, its milestones or one milestone, and the writes
 * the pages offer (`milestoneAffordances`, the predicates the usecases
 * assert). A project or milestone the viewer cannot see is a 404, and so is a
 * viewer without `pm_projects.view`.
 */
import { getTenantCtx } from '@/app-layer/context';
import { mayViewAnalytics } from '@/app-layer/policies/pm/analytics';
import { milestoneAffordances } from '@/app-layer/policies/pm/milestone';
import { savedViewAffordances } from '@/app-layer/policies/pm/saved-view';
import { getMilestone, listMilestones } from '@/app-layer/usecases/pm/milestone';
import { holdsPmKey } from '@/app-layer/usecases/pm/policy';
import { getPmWorkItemViewConfig, workItemAffordances } from '@/app-layer/usecases/pm/work-item-views';
import { notFound } from '@/lib/errors/types';
import type { MilestoneAffordances, MilestoneData, SavedViewAffordances, ViewProject, WorkItemAffordances, WorkItemViewConfig } from '@/lib/pm/work-items/types';

import { orNotFound } from './work-item-pages.server';

/** The page's project, by its key prefix, from the view configuration (a project the viewer cannot see is absent). */
function projectOf(config: WorkItemViewConfig, keyPrefix: string): ViewProject {
    const project = config.projects.find((p) => p.keyPrefix === keyPrefix.toUpperCase());
    if (!project) throw notFound('Project not found');
    return project;
}

export async function milestonesPageContext(
    tenantSlug: string,
    keyPrefix: string,
): Promise<{ project: ViewProject; milestones: MilestoneData[]; affordances: MilestoneAffordances }> {
    return orNotFound(async () => {
        const ctx = await getTenantCtx({ tenantSlug });
        const project = projectOf(await getPmWorkItemViewConfig(ctx), keyPrefix);
        const milestones = await listMilestones(ctx, project.id);
        return { project, milestones, affordances: milestoneAffordances(ctx) };
    });
}

export async function milestonePageContext(
    tenantSlug: string,
    keyPrefix: string,
    milestoneId: string,
): Promise<{
    project: ViewProject;
    milestone: MilestoneData;
    config: WorkItemViewConfig;
    workItemAffordances: WorkItemAffordances;
    affordances: MilestoneAffordances;
    savedViews: SavedViewAffordances | null;
    /** Whether the page shows its forecast (A23c; `mayViewAnalytics`). */
    forecast: boolean;
}> {
    return orNotFound(async () => {
        const ctx = await getTenantCtx({ tenantSlug });
        const config = await getPmWorkItemViewConfig(ctx, { projectKeyPrefix: keyPrefix });
        const project = projectOf(config, keyPrefix);
        const milestone = await getMilestone(ctx, project.id, milestoneId);
        return {
            project,
            milestone,
            config,
            workItemAffordances: workItemAffordances(ctx, { config, projectKeyPrefix: keyPrefix }),
            affordances: milestoneAffordances(ctx),
            savedViews: holdsPmKey(ctx, 'pm_views', 'view') ? savedViewAffordances(ctx) : null,
            forecast: mayViewAnalytics(ctx),
        };
    });
}
