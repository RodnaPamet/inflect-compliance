import { getTranslations } from 'next-intl/server';

import { ChecklistRecordsList } from '@/components/pm/checklists/record/ChecklistRecordsList';
import { ProjectName } from '@/components/pm/projects/access/PrivateMark';
import { projectChecklistRecordsPageContext } from '@/lib/pm/server/checklist-pages.server';

export const dynamic = 'force-dynamic';

/**
 * A PM project's checklist records (Islestone module A33c; Islestone's
 * `/projects/<key>/checklists/records`), the second tab of its checklists. Started under
 * `pm_checklists.record`, asked on the server, and never in an archived project.
 */
export default async function PmProjectChecklistRecordsPage({ params }: { params: Promise<{ tenantSlug: string; projectKey: string }> }) {
    const { tenantSlug, projectKey } = await params;
    const { project, canStart } = await projectChecklistRecordsPageContext(tenantSlug, decodeURIComponent(projectKey));
    const t = await getTranslations('modules.pm.checklists.records');
    return (
        <ChecklistRecordsList
            title={t('projectTitle', { project: project.name })}
            description={<ProjectName isPrivate={project.isPrivate}>{t('projectDescription')}</ProjectName>}
            tabsBase={`/pm/projects/${encodeURIComponent(project.keyPrefix)}/checklists`}
            projectId={project.id}
            projects={[project]}
            canStart={canStart}
            back={{ smart: true }}
        />
    );
}
