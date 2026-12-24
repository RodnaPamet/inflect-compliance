/**
 * /api/t/[tenantSlug]/erp/migration-packs/[packId]/accept (Inflect Business P27.1)
 *
 * POST: a second person accepts what ERP holds.
 */
import type { NextRequest } from 'next/server';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { ErpMigrationVersionBody } from '@/app-layer/schemas/erp/migration.schemas';
import { acceptErpMigrationPack } from '@/app-layer/usecases/erp/cutover/migration-accept';

type Params = { tenantSlug: string; packId: string };

export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { packId } = await params;
        return jsonResponse(await acceptErpMigrationPack(ctx, packId, ErpMigrationVersionBody.parse(await req.json())));
    }),
);
