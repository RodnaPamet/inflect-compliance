import { getTranslations } from 'next-intl/server';

import { ProjectsList } from '@/components/pm/work-items/ProjectsList';
import { pmWorkItemPageContext } from '@/lib/pm/server/work-item-pages.server';

export const dynamic = 'force-dynamic';

/** The PM module's projects the reader sees (Islestone module A3; Islestone's `/projects`). */
export default async function PmProjectsPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const { config } = await pmWorkItemPageContext(tenantSlug);
    const t = await getTranslations('modules.pm.workItems');
    return <ProjectsList title={t('projects.title')} projects={config.projects} teams={config.teams} />;
}
