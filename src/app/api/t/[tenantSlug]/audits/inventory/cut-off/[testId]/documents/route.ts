import { NextRequest } from 'next/server';
import { listCutoffDocuments } from '@/app-layer/usecases/audit-inventory-cutoff';
import { CutoffDocumentsQuerySchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; testId: string };

/** A page of the window's documents, nearest to the period end first, each with its last check. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('audits.view', async (req: NextRequest, { params }, ctx) => {
        const { testId } = await params;
        const query = CutoffDocumentsQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listCutoffDocuments(ctx, testId, query));
    }),
);
