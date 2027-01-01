/**
 * /api/t/[tenantSlug]/erp/migration-packs/[packId]/stock-costs (Inflect Business P27.1)
 *
 * POST: state what the stock that came over cost. Another person approves it.
 */
import type { NextRequest } from 'next/server';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { ErpMigrationEmptyBody } from '@/app-layer/schemas/erp/migration.schemas';
import { prepareErpMigrationStockCosts } from '@/app-layer/usecases/erp/cutover/migration-load';

type Params = { tenantSlug: string; packId: string };

export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { packId } = await params;
        ErpMigrationEmptyBody.parse(await req.json());
        return jsonResponse(await prepareErpMigrationStockCosts(ctx, packId));
    }),
);
