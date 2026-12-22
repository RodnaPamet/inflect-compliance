import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpFilingAttempts } from '@/app-layer/usecases/erp/filing/attempt-reads';
import { prepareErpFilingAttempt } from '@/app-layer/usecases/erp/filing/attempts';
import { ErpFilingAttemptListQuery, ErpFilingAttemptPrepareBody } from '@/app-layer/schemas/erp/filing-packets.schemas';

type Params = { tenantSlug: string };

/** The attempts to file of a book, newest first (P19). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, _route, ctx) => {
        const input = ErpFilingAttemptListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpFilingAttempts(ctx, input));
    }),
);

/** Get an approved packet ready to file. Nothing is sent. The same command replays. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.filings_manage', async (req: NextRequest, _route, ctx) => {
        const input = ErpFilingAttemptPrepareBody.parse(await req.json());
        const result = await prepareErpFilingAttempt(ctx, input);
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
