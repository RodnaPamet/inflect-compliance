/**
 * DELETE /api/t/[tenantSlug]/audits/evidence-requests/[requestId]/templates/[templateId]
 * — remove a template file (Infleqt Audit 4Uf). Whoever may edit the request,
 * while it is Draft, Open or Returned; the usecase asks.
 */
import { NextRequest } from 'next/server';
import { removeRequestTemplate } from '@/app-layer/usecases/evidence-request-templates';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; requestId: string; templateId: string };

export const DELETE = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (_req: NextRequest, { params }, ctx) => {
        const { requestId, templateId } = await params;
        await removeRequestTemplate(ctx, requestId, templateId);
        return jsonResponse({ removed: true });
    }),
);
