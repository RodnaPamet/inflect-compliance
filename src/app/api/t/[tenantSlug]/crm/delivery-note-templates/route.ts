import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listCrmDeliveryNoteTemplateChoices } from '@/app-layer/usecases/crm/delivery-note-templates';

/**
 * The templates a delivery note can be issued with now: each one not
 * retired, at its latest version, with its custom fields (P10.3). For a
 * person who works fulfilment or manages sales.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>({ keys: ['crm.fulfilment', 'crm.team_manage'], mode: 'any' }, async (_req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listCrmDeliveryNoteTemplateChoices(ctx));
    }),
);
