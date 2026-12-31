import { getTranslations } from 'next-intl/server';

import { ChecklistsView } from '@/components/pm/checklists/ChecklistsView';
import { checklistsPageContext } from '@/lib/pm/server/checklist-pages.server';

export const dynamic = 'force-dynamic';

/**
 * The PM Checklists page (Islestone module A33c; Islestone's `/checklists`, its owner
 * decision 479): the workspace's checklists and every visible project's, each opening
 * its editor. Read under `pm_checklists.view`, asked on the server (a 404 otherwise);
 * "Checklist" creates a workspace checklist only for a viewer who may. Its second tab is
 * `/pm/checklists/records`.
 */
export default async function PmChecklistsPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const { affordances, projects } = await checklistsPageContext(tenantSlug);
    const t = await getTranslations('modules.pm.checklists');
    return (
        <ChecklistsView
            scope={{ kind: 'all' }}
            tabsBase="/pm/checklists"
            title={t('title')}
            description={t('description')}
            projects={projects}
            newHref={affordances.manageWorkspaceChecklists ? '/pm/checklists/new' : undefined}
        />
    );
}
