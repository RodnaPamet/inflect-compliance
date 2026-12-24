/**
 * /api/t/[tenantSlug]/erp/migration-packs/[packId]/withdraw (Inflect Business P27.1)
 *
 * POST: take a set of records back. Once it is signed the usecase asks for the
 * approving key as well.
 */
import type { NextRequest } from 'next/server';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { ErpMigrationWithdrawBody } from '@/app-layer/schemas/erp/migration.schemas';
import { withdrawErpMigrationPack } from '@/app-layer/usecases/erp/cutover/migration-packs';

type Params = { tenantSlug: string; packId: string };

export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { packId } = await params;
        return jsonResponse(await withdrawErpMigrationPack(ctx, packId, ErpMigrationWithdrawBody.parse(await req.json())));
    }),
);
