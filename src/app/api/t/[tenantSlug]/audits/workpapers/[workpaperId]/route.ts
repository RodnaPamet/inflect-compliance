/**
 * #6034 — one of the auditor agent's workpapers, for its page.
 *
 *   GET /api/t/:slug/audits/workpapers/:workpaperId
 *       the record, its stored narrative, and the auditor agent that wrote it
 *
 * Gated as the list is: `audits.manage` OR `audits.workpaper_view`. A denial
 * writes a hash-chained `AUTHZ_DENIED` row. Read-only.
 */
import { NextRequest } from 'next/server';
import { getAuditWorkpaperDetail } from '@/app-layer/usecases/audit-workpaper';
import { requirePermission } from '@/lib/security/permission-middleware';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workpaperId: string }>(
        { keys: ['audits.manage', 'audits.workpaper_view'], mode: 'any' },
        async (_req: NextRequest, { params }, ctx) =>
            jsonResponse(await getAuditWorkpaperDetail(ctx, params.workpaperId)),
    ),
);
