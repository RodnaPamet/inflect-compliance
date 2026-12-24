import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { readErpReleaseGate } from '@/app-layer/usecases/erp/release-gate';

type Params = { tenantSlug: string; bookId: string };

/** What the release of ERP for a book still needs (Inflect Business P27). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await readErpReleaseGate(ctx, bookId));
    }),
);
