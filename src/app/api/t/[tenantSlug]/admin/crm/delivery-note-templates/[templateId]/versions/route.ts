import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { CrmDeliveryNoteTemplateVersionBody } from '@/app-layer/schemas/crm/delivery-note.schemas';
import { addCrmDeliveryNoteTemplateVersion } from '@/app-layer/usecases/crm/delivery-note-templates';

/**
 * A new version of a template's definition, naming the template version
 * read (P10.3). Earlier versions stay as they were, and so does every note
 * issued with them. 409 when the definition is the latest one unchanged.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, templateId: string }>('crm.team_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmDeliveryNoteTemplateVersionBody);
        return jsonResponse(await addCrmDeliveryNoteTemplateVersion(ctx, params.templateId, body), { status: 201 });
    }),
);
