/**
 * /api/t/[tenantSlug]/erp/migration-packs/[packId]/refresh (Inflect Business P27.1)
 *
 * POST: read back what was approved meanwhile. The route asks for
 * the read key and the usecase for either accounting key: whoever prepares and
 * whoever approves both need it.
 */
import type { NextRequest } from 'next/server';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { ErpMigrationEmptyBody } from '@/app-layer/schemas/erp/migration.schemas';
import { refreshErpMigrationPack } from '@/app-layer/usecases/erp/cutover/migration-refresh';

type Params = { tenantSlug: string; packId: string };

export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { packId } = await params;
        ErpMigrationEmptyBody.parse(await req.json());
        return jsonResponse(await refreshErpMigrationPack(ctx, packId));
    }),
);
