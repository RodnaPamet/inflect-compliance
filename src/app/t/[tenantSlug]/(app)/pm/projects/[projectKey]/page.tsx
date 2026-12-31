import { notFound } from 'next/navigation';

import { ForecastSection } from '@/components/pm/analytics/forecast';
import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { WorkItemsView } from '@/components/pm/work-items/WorkItemsView';
import { ProjectChecklistsLink } from '@/components/pm/checklists/ProjectChecklistsLink';
import { ProjectIntakeLink } from '@/components/pm/intake/ProjectIntakeLink';
import { ProjectMilestonesLink } from '@/components/pm/milestones/ProjectMilestonesLink';
import { ProjectPagesLink } from '@/components/pm/pages/ProjectPagesLink';
import { ProjectRecipientListsLink } from '@/components/pm/recipient-lists/ProjectRecipientListsLink';
import { ProjectName } from '@/components/pm/projects/access/PrivateMark';
import { ProjectPeopleLink } from '@/components/pm/projects/access/WhoCanSeeLink';
import { ProjectPublicLink } from '@/components/pm/public-links/ProjectPublicLink';
import { ProjectDueDate } from '@/components/pm/projects/ProjectDueDate';
import { ProjectTokenBudget } from '@/components/pm/projects/ProjectTokenBudget';
import { SampleProjectNotice } from '@/components/pm/projects/SampleProjectNotice';
import { ProjectStatusLink } from '@/components/pm/status/ProjectStatusLink';
import { ProjectTimeButton } from '@/components/pm/time/ProjectTimeButton';
import { mayViewAnalytics } from '@/app-layer/policies/pm/analytics';
import { mayReadChecklists } from '@/app-layer/policies/pm/checklist';
import { mayReadIntake } from '@/app-layer/policies/pm/intake';
import { mayReadMilestones } from '@/app-layer/policies/pm/milestone';
import { mayReadPages } from '@/app-layer/policies/pm/page';
import { mayManageItemTemplates } from '@/app-layer/policies/pm/template';
import { mayManageRates } from '@/app-layer/policies/pm/time';
import { mayArchiveProject, mayEditProject } from '@/app-layer/policies/pm/work-config';
import { getPublicLinkState } from '@/app-layer/usecases/pm/public-link';
import { ItemTemplatesButton } from '@/components/pm/work-items/templates/ItemTemplatesButton';
import { pmWorkItemPageContext, serverFiltersOf } from '@/lib/pm/server/work-item-pages.server';

export const dynamic = 'force-dynamic';

/**
 * One PM project's work items, by its key prefix (Islestone module A3;
 * Islestone's `/projects/<key>`). A project the reader does not see is a 404.
 */
export default async function PmProjectPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string; projectKey: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug, projectKey } = await params;
    const { ctx, config, affordances, savedViews } = await pmWorkItemPageContext(tenantSlug, { projectKeyPrefix: projectKey });
    const project = config.projects.find((p) => p.keyPrefix === projectKey.toUpperCase());
    if (!project) notFound();
    // What stands beside the project for its own people is left out for a guest (8.4g).
    const guest = !!ctx.projectGuest;
    // The forecast of the project's open items, and the toolbar's action for its filters (A23c).
    const forecast = mayViewAnalytics(ctx);
    const numbers = forecast && !project.archived ? <ForecastSection filters={{ projectId: project.id }} compact /> : undefined;
    // Its roadmap shown to anyone with a link (8.4e): null where there is nothing to say of one.
    const publicLink = await getPublicLinkState(ctx, { projectId: project.id });
    return (
        <WorkConfigProvider config={config} affordances={affordances} live>
            <WorkItemsView
                scope={{ projectId: project.id, teamId: project.teamId }}
                title={project.name}
                description={<ProjectName isPrivate={project.isPrivate}>{project.keyPrefix}</ProjectName>}
                viewKey={`project:${project.id}`}
                back={{ smart: true }}
                savedViews={savedViews}
                forecast={forecast}
                summary={
                    // The sample project says what it is (8.2), above the numbers of its items.
                    project.sample ? (
                        <div className="space-y-default">
                            <SampleProjectNotice projectId={project.id} canDelete={mayArchiveProject(ctx)} />
                            {numbers}
                        </div>
                    ) : (
                        numbers
                    )
                }
                links={
                    <>
                        {/* Its people, and who may change them (8.4d). */}
                        {!guest && <ProjectPeopleLink keyPrefix={project.keyPrefix} />}
                        {/* Its deadline (A14c): an archived project's is read-only. */}
                        <ProjectDueDate projectId={project.id} projectName={project.name} dueDate={project.dueDate ?? null} canEdit={mayEditProject(ctx) && !project.archived} />
                        {/* Said to everybody who reads the project, before anything else it links to (8.4e). */}
                        {publicLink && <ProjectPublicLink projectId={project.id} projectName={project.name} state={publicLink} />}
                        {/* What happened in a period and what puts it at risk (7.4a). */}
                        {(forecast || guest) && <ProjectStatusLink keyPrefix={project.keyPrefix} reportsOnly={guest} />}
                        {/* The requests sent to it, and how many are new (f5). */}
                        {mayReadIntake(ctx) && <ProjectIntakeLink projectId={project.id} keyPrefix={project.keyPrefix} />}
                        {mayReadMilestones(ctx) && <ProjectMilestonesLink keyPrefix={project.keyPrefix} />}
                        {mayReadPages(ctx) && <ProjectPagesLink keyPrefix={project.keyPrefix} />}
                        {mayReadChecklists(ctx) && <ProjectChecklistsLink keyPrefix={project.keyPrefix} recordsOnly={guest} />}
                        {!guest && <ProjectRecipientListsLink keyPrefix={project.keyPrefix} />}
                        {/* Its billable default and rates (A20c): only for a person who may see rates. */}
                        {mayManageRates(ctx) && <ProjectTimeButton projectId={project.id} projectName={project.name} />}
                        {/* What agents may use on its items in a month (6.3f): an archived project's is read-only, and nothing starts there. */}
                        {mayEditProject(ctx) && !project.archived && <ProjectTokenBudget projectId={project.id} projectName={project.name} />}
                        {/* An archived project's templates are read-only (A7c1): no manager there. */}
                        {mayManageItemTemplates(ctx) && !project.archived && <ItemTemplatesButton projectId={project.id} teamId={project.teamId} projectName={project.name} />}
                    </>
                }
                serverFilters={serverFiltersOf(await searchParams)}
            />
        </WorkConfigProvider>
    );
}
