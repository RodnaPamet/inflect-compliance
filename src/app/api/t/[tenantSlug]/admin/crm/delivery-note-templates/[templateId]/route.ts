import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { CrmDeliveryNoteTemplateUpdateBody } from '@/app-layer/schemas/crm/delivery-note.schemas';
import { getCrmDeliveryNoteTemplate, updateCrmDeliveryNoteTemplate } from '@/app-layer/usecases/crm/delivery-note-templates';

/** One delivery-note template: every version, newest first, and what the caller may do (P10.3). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, templateId: string }>('crm.team_manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmDeliveryNoteTemplate(ctx, params.templateId));
    }),
);

/**
 * Rename a template or retire it for good, naming the version read (409
 * `CRM_STALE_VERSION` with the latest). A retired template issues no new
 * note; the notes it issued keep their stored PDF.
 */
export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, templateId: string }>('crm.team_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmDeliveryNoteTemplateUpdateBody);
        return jsonResponse(await updateCrmDeliveryNoteTemplate(ctx, params.templateId, body));
    }),
);
