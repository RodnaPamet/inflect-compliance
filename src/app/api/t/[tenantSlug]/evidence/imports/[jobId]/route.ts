/**
 * GET /api/t/[tenantSlug]/evidence/imports/[jobId] — Epic 43.3
 *
 * How one evidence import stands: polled while it runs, and there for thirty
 * days after. `jobId` is the import's id, which the start answers with and a
 * finished upload in pieces names as its record.
 */
import { NextRequest } from 'next/server';

import { getTenantCtx } from '@/app-layer/context';
import { getEvidenceImport } from '@/app-layer/usecases/evidence-bulk-import';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

export const GET = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<{ tenantSlug: string; jobId: string }> }) => {
    const { jobId, ...tenant } = await params;
    const ctx = await getTenantCtx(tenant, req);
    return jsonResponse(await getEvidenceImport(ctx, jobId));
});
