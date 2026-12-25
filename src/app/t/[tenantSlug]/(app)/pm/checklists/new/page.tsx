import { ChecklistEditor } from '@/components/pm/checklists/ChecklistEditor';
import { newChecklistContext } from '@/lib/pm/server/checklist-pages.server';

export const dynamic = 'force-dynamic';

/**
 * A new workspace checklist (Islestone module A33c; Islestone's `/checklists/new`): a
 * 404 for a viewer who may not create one, asked on the server.
 */
export default async function PmNewChecklistPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const ctx = await newChecklistContext(tenantSlug, null);
    return <ChecklistEditor initial={null} project={null} canManage={ctx.canManage} files={ctx.files} types={ctx.types} back={{ smart: true }} />;
}
