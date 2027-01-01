/**
 * /api/t/[tenantSlug]/erp/migration-packs/[packId]/rows/[rowId]/set-aside (Inflect Business P27.1)
 *
 * POST: leave one held row out, for a reason from a closed list.
 */
import type { NextRequest } from 'next/server';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { ErpMigrationSetAsideBody } from '@/app-layer/schemas/erp/migration.schemas';
import { setAsideErpMigrationRow } from '@/app-layer/usecases/erp/cutover/migration-load';

type Params = { tenantSlug: string; packId: string; rowId: string };

export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { packId, rowId } = await params;
        return jsonResponse(await setAsideErpMigrationRow(ctx, packId, rowId, ErpMigrationSetAsideBody.parse(await req.json())));
    }),
);
