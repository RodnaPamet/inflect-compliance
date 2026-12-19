import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { CrmDeliveryNoteTemplateCreateBody } from '@/app-layer/schemas/crm/delivery-note.schemas';
import { createCrmDeliveryNoteTemplate, listCrmDeliveryNoteTemplates } from '@/app-layer/usecases/crm/delivery-note-templates';

/** The workspace's delivery-note templates, retired ones too (P10.3). A sales manager's, a person, never a key. */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.team_manage', async (_req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listCrmDeliveryNoteTemplates(ctx));
    }),
);

/**
 * Add a delivery-note template: its label and its first version (custom
 * fields, closing lines, what its lines show). 409 when the label is taken
 * or the workspace holds its most.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.team_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmDeliveryNoteTemplateCreateBody);
        return jsonResponse(await createCrmDeliveryNoteTemplate(ctx, body), { status: 201 });
    }),
);
