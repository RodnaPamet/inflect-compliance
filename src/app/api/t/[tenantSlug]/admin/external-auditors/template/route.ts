/**
 * /api/t/:slug/admin/external-auditors/template (#6044)
 *
 * PUT — save the tenant's default for a new External auditor: the areas, the
 *       scope mode and the expiry in days. Configuration only: the pane copies
 *       it into the invite form, and nothing reads it for authority.
 *
 * Requires admin.members.
 */
import { NextRequest } from 'next/server';
import { requirePermission } from '@/lib/security/permission-middleware';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import { ExternalAuditorGrantTemplateInputSchema } from '@/app-layer/schemas/external-auditor.schemas';
import { setExternalAuditorGrantTemplate } from '@/app-layer/usecases/external-auditors';

export const PUT = withApiErrorHandling(
    requirePermission('admin.members', async (req: NextRequest, _routeArgs, ctx) => {
        const input = ExternalAuditorGrantTemplateInputSchema.parse(await req.json());
        return jsonResponse(await setExternalAuditorGrantTemplate(ctx, input));
    }),
);
