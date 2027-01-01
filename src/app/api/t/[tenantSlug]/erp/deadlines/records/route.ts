import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpDutyHistory, recordErpDuty } from '@/app-layer/usecases/erp/duties';
import { ErpDutyHistoryQuery, ErpDutyRecordBody } from '@/app-layer/schemas/erp/checks.schemas';

type Params = { tenantSlug: string };

/** What was recorded about one duty (P30). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, _route, ctx) => {
        return jsonResponse(await getErpDutyHistory(ctx, ErpDutyHistoryQuery.parse(Object.fromEntries(req.nextUrl.searchParams))));
    }),
);

/** Record what became of a duty, or that something happened. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.filings_manage', async (req: NextRequest, _route, ctx) => {
        const result = await recordErpDuty(ctx, ErpDutyRecordBody.parse(await req.json()));
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
