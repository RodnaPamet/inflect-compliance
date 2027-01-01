import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpLostEffectListQuery, ErpLostEffectRecordBody } from '@/app-layer/schemas/erp/cutover.schemas';
import { listErpLostEffects, recordErpLostEffect } from '@/app-layer/usecases/erp/cutover/lost-effects';

type Params = { tenantSlug: string };

/** What a restore lost, and naming one more thing found later (Inflect Business P27). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, _routeArgs, ctx) => {
        const query = ErpLostEffectListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listErpLostEffects(ctx, query));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, _routeArgs, ctx) => {
        const input = ErpLostEffectRecordBody.parse(await req.json());
        return jsonResponse(await recordErpLostEffect(ctx, input), { status: 201 });
    }),
);
