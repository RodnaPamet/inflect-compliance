/**
 * /api/t/[tenantSlug]/erp/migration-packs/[packId]/rows (Inflect Business P27.1)
 *
 * GET: one kind's rows, a page at a time. POST: stage the next rows; the same
 * rows sent again at the same lines change nothing (200, else 201).
 */
import type { NextRequest } from 'next/server';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { ErpMigrationRowListQuery, ErpMigrationStageBody } from '@/app-layer/schemas/erp/migration.schemas';
import { listErpMigrationRows, stageErpMigrationRows } from '@/app-layer/usecases/erp/cutover/migration-packs';

type Params = { tenantSlug: string; packId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { packId } = await params;
        return jsonResponse(await listErpMigrationRows(ctx, packId, ErpMigrationRowListQuery.parse(Object.fromEntries(req.nextUrl.searchParams))));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { packId } = await params;
        const staged = await stageErpMigrationRows(ctx, packId, ErpMigrationStageBody.parse(await req.json()));
        return jsonResponse(staged, { status: staged.replayed ? 200 : 201 });
    }),
);
