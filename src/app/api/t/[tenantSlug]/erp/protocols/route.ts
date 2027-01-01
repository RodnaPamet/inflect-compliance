import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { issueErpSelfChargeProtocol, listErpSelfChargeProtocols } from '@/app-layer/usecases/erp/self-charge-protocols';
import { ErpProtocolIssueBody, ErpProtocolListQuery } from '@/app-layer/schemas/erp/tax.schemas';

type Params = { tenantSlug: string };

/** A book's self-charge protocols, newest number first. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, _route, ctx) => {
        return jsonResponse(await listErpSelfChargeProtocols(ctx, ErpProtocolListQuery.parse(Object.fromEntries(req.nextUrl.searchParams))));
    }),
);

/** Issue the protocol of a bill bought from abroad; a retry answers with the same one. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, _route, ctx) => {
        const protocol = await issueErpSelfChargeProtocol(ctx, ErpProtocolIssueBody.parse(await req.json()));
        return jsonResponse(protocol, { status: protocol.replayed ? 200 : 201 });
    }),
);
