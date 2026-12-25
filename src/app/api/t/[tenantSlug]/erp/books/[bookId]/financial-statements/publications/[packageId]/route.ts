import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpPublicationPackage } from '@/app-layer/usecases/erp/statements/publication';

type Params = { tenantSlug: string; bookId: string; packageId: string };

/** One publication package with what it lists (P18.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { bookId, packageId } = await params;
        return jsonResponse(await getErpPublicationPackage(ctx, bookId, packageId));
    }),
);
