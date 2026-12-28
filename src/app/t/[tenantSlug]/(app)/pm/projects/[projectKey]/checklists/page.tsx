import { getTranslations } from 'next-intl/server';

import { ChecklistsView } from '@/components/pm/checklists/ChecklistsView';
import { ProjectName } from '@/components/pm/projects/access/PrivateMark';
import { projectChecklistsPageContext } from '@/lib/pm/server/checklist-pages.server';

export const dynamic = 'force-dynamic';

/**
 * A PM project's checklists (Islestone module A33c; Islestone's
 * `/projects/<key>/checklists`), reached from the project's page. Created and changed
 * under `pm_checklists.manage`, asked on the server; an archived project's are
 * read-only. An unknown or invisible project is a 404. Its records are the second tab.
 */
export default async function PmProjectChecklistsPage({ params }: { params: Promise<{ tenantSlug: string; projectKey: string }> }) {
    const { tenantSlug, projectKey } = await params;
    const { project, canManage } = await projectChecklistsPageContext(tenantSlug, decodeURIComponent(projectKey));
    const t = await getTranslations('modules.pm.checklists');
    const base = `/pm/projects/${encodeURIComponent(project.keyPrefix)}/checklists`;
    return (
        <ChecklistsView
            scope={{ kind: 'project', projectId: project.id }}
            tabsBase={base}
            title={t('projectTitle', { project: project.name })}
            description={<ProjectName isPrivate={project.isPrivate}>{t('projectDescription')}</ProjectName>}
            newHref={canManage ? `${base}/new` : undefined}
            readOnlyNote={project.archived ? t('projectArchived') : undefined}
            back={{ smart: true }}
        />
    );
}
