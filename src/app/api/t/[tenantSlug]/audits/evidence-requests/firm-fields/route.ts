/**
 * GET /api/t/[tenantSlug]/audits/evidence-requests/firm-fields — the audit
 * firm's named request fields and their lists (Infleqt Audit 4Ug), for the
 * request form. Empty outside an audit firm. The firm sets them on its own
 * settings page; a workspace only reads them.
 */
import { NextRequest } from 'next/server';
import { listFirmRequestFields } from '@/app-layer/usecases/audit-evidence-requests';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

export const GET = withApiErrorHandling(
    requirePermission('audits.view', async (_req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listFirmRequestFields(ctx));
    }),
);
