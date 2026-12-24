import { getTranslations } from 'next-intl/server';

import { mayReadGoals } from '@/app-layer/policies/pm/goal';
import { mayCreateProject } from '@/app-layer/policies/pm/work-config';
import { holdsPmKey } from '@/app-layer/usecases/pm/policy';
import { ProjectsList } from '@/components/pm/work-items/ProjectsList';
import { pmWorkItemPageContext } from '@/lib/pm/server/work-item-pages.server';

export const dynamic = 'force-dynamic';

/**
 * The PM module's projects the reader sees (Islestone module A3; Islestone's
 * `/projects`), and the create for a holder of `pm_projects.create` (A4b).
 */
export default async function PmProjectsPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const { ctx, config } = await pmWorkItemPageContext(tenantSlug);
    const t = await getTranslations('modules.pm.workItems');
    return (
        <ProjectsList
            title={t('projects.title')}
            projects={config.projects}
            teams={config.teams}
            createProject={mayCreateProject(ctx)}
            teamsHref={holdsPmKey(ctx, 'pm_admin', 'view') ? `/t/${tenantSlug}/admin/pm/teams` : undefined}
            offerInitiative={mayReadGoals(ctx)}
        />
    );
}
