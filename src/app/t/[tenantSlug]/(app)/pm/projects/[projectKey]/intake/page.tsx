import { getTranslations } from 'next-intl/server';

import { IntakeView } from '@/components/pm/intake/IntakeView';
import { ProjectName } from '@/components/pm/projects/access/PrivateMark';
import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { intakePageContext } from '@/lib/pm/server/intake-pages.server';

export const dynamic = 'force-dynamic';

/** One PM project's Intake (Islestone module A8). An unknown or invisible prefix is a 404. */
export default async function PmProjectIntakePage({ params }: { params: Promise<{ tenantSlug: string; projectKey: string }> }) {
    const { tenantSlug, projectKey } = await params;
    const prefix = decodeURIComponent(projectKey).toUpperCase();
    const { config, workItemAffordances, affordances, suggestion, project } = await intakePageContext(tenantSlug, { projectKeyPrefix: prefix });
    const t = await getTranslations('modules.pm.intake');
    return (
        <WorkConfigProvider config={config} affordances={workItemAffordances}>
            <IntakeView
                title={t('projectTitle', { project: project!.name })}
                description={<ProjectName isPrivate={project!.isPrivate}>{project!.keyPrefix}</ProjectName>}
                projectId={project!.id}
                affordances={affordances}
                suggestion={suggestion}
                back={{ smart: true }}
            />
        </WorkConfigProvider>
    );
}
