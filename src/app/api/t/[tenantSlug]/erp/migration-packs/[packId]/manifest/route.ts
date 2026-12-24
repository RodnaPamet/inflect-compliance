/**
 * /api/t/[tenantSlug]/erp/migration-packs/[packId]/manifest (Inflect Business P27.1)
 *
 * GET: what would be signed now, and what stands in the way. The route asks for
 * the read key and the usecase for either accounting key: whoever prepares and
 * whoever approves both need it.
 */
import type { NextRequest } from 'next/server';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { ErpMigrationManifestQuery } from '@/app-layer/schemas/erp/migration.schemas';
import { previewErpMigrationManifest } from '@/app-layer/usecases/erp/cutover/migration-packs';

type Params = { tenantSlug: string; packId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { packId } = await params;
        return jsonResponse(await previewErpMigrationManifest(ctx, packId, ErpMigrationManifestQuery.parse(Object.fromEntries(req.nextUrl.searchParams))));
    }),
);
