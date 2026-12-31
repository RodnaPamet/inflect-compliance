import { ChecklistEditor } from '@/components/pm/checklists/ChecklistEditor';
import { checklistEditorContext } from '@/lib/pm/server/checklist-pages.server';

export const dynamic = 'force-dynamic';

/**
 * One checklist's editor, either scope (Islestone module A33c; Islestone's
 * `/checklists/<id>`): read by everyone who reads checklists, changed by a viewer the
 * server says may change its scope. An unknown or invisible checklist is a 404.
 */
export default async function PmChecklistPage({ params }: { params: Promise<{ tenantSlug: string; checklistId: string }> }) {
    const { tenantSlug, checklistId } = await params;
    const ctx = await checklistEditorContext(tenantSlug, checklistId);
    return (
        <ChecklistEditor
            key={`${ctx.checklist?.id}-${ctx.checklist?.currentVersionNumber}`}
            initial={ctx.checklist}
            project={ctx.project}
            canManage={ctx.canManage}
            files={ctx.files}
            types={ctx.types}
            back={{ smart: true }}
        />
    );
}
