import { ChecklistEditor } from '@/components/pm/checklists/ChecklistEditor';
import { newChecklistContext } from '@/lib/pm/server/checklist-pages.server';

export const dynamic = 'force-dynamic';

/**
 * A new checklist of one PM project (Islestone module A33c; Islestone's
 * `/projects/<key>/checklists/new`): a 404 for a viewer who may not create one there, or
 * an archived project.
 */
export default async function PmNewProjectChecklistPage({ params }: { params: Promise<{ tenantSlug: string; projectKey: string }> }) {
    const { tenantSlug, projectKey } = await params;
    const ctx = await newChecklistContext(tenantSlug, decodeURIComponent(projectKey));
    return <ChecklistEditor initial={null} project={ctx.project} canManage={ctx.canManage} files={ctx.files} types={ctx.types} back={{ smart: true }} />;
}
