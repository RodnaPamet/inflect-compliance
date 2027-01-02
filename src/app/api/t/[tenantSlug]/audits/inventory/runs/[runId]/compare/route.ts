import { NextRequest } from 'next/server';
import { compareMarginRuns } from '@/app-layer/usecases/audit-inventory-margin-compare';
import { CompareMarginQuerySchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; runId: string };

/** A margin beside one of an earlier audit: the whole, the groups and a page of the products (Infleqt Audit 8d). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('audits.view', async (req: NextRequest, { params }, ctx) => {
        const { runId } = await params;
        const query = CompareMarginQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await compareMarginRuns(ctx, runId, query));
    }),
);
