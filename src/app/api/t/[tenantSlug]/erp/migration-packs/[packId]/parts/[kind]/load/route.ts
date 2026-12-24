/**
 * /api/t/[tenantSlug]/erp/migration-packs/[packId]/parts/[kind]/load (Inflect Business P27.1)
 *
 * POST: bring one kind over, for about twenty seconds. `more` says whether to
 * ask again. The usecase asks for the kind's own key as well.
 */
import type { NextRequest } from 'next/server';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { ErpMigrationKind, ErpMigrationLoadBody } from '@/app-layer/schemas/erp/migration.schemas';
import { loadErpMigrationPart } from '@/app-layer/usecases/erp/cutover/migration-load';

type Params = { tenantSlug: string; packId: string; kind: string };

export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { packId, kind } = await params;
        const { retryHeld } = ErpMigrationLoadBody.parse(await req.json());
        return jsonResponse(await loadErpMigrationPart(ctx, packId, { rowKind: ErpMigrationKind.parse(kind), retryHeld }));
    }),
);
