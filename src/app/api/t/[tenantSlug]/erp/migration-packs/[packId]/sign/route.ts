/**
 * /api/t/[tenantSlug]/erp/migration-packs/[packId]/sign (Inflect Business P27.1)
 *
 * POST: a person who approves accounting signs the manifest they read.
 */
import type { NextRequest } from 'next/server';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { ErpMigrationSignBody } from '@/app-layer/schemas/erp/migration.schemas';
import { signErpMigrationPack } from '@/app-layer/usecases/erp/cutover/migration-packs';

type Params = { tenantSlug: string; packId: string };

export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { packId } = await params;
        return jsonResponse(await signErpMigrationPack(ctx, packId, ErpMigrationSignBody.parse(await req.json())));
    }),
);
