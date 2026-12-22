import { RecipientListsView } from '@/components/pm/recipient-lists/RecipientListsView';
import { projectRecipientListsPageContext } from '@/lib/pm/server/recipient-list-pages.server';

export const dynamic = 'force-dynamic';

/**
 * A PM project's recipient lists (Islestone module A12g2; Islestone's
 * `/projects/<key>/recipient-lists`), reached from the project's page. An
 * unknown or invisible project is a 404.
 */
export default async function PmProjectRecipientListsPage({ params }: { params: Promise<{ tenantSlug: string; projectKey: string }> }) {
    const { tenantSlug, projectKey } = await params;
    const { project, canManage } = await projectRecipientListsPageContext(tenantSlug, decodeURIComponent(projectKey));
    return <RecipientListsView project={project} canManage={canManage} back={{ smart: true }} />;
}
