/**
 * /api/t/[tenantSlug]/erp/migration-packs/[packId]/reading (Inflect Business P27.1)
 *
 * GET: what ERP holds against what was signed, read now. The route asks for
 * the read key and the usecase for either accounting key: whoever prepares and
 * whoever approves both need it.
 */
import type { NextRequest } from 'next/server';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { readErpMigrationReading } from '@/app-layer/usecases/erp/cutover/migration-accept';

type Params = { tenantSlug: string; packId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { packId } = await params;
        return jsonResponse(await readErpMigrationReading(ctx, packId));
    }),
);
