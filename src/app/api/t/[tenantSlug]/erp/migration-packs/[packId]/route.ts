/**
 * /api/t/[tenantSlug]/erp/migration-packs/[packId] (Inflect Business P27.1)
 *
 * GET: one set of records, its kinds and what the caller may do.
 */
import type { NextRequest } from 'next/server';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getErpMigrationPack } from '@/app-layer/usecases/erp/cutover/migration-packs';

type Params = { tenantSlug: string; packId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { packId } = await params;
        return jsonResponse(await getErpMigrationPack(ctx, packId));
    }),
);
