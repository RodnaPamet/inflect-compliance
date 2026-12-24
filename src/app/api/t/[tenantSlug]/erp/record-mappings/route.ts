import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpCrmMappings, mapErpCrmRecord } from '@/app-layer/usecases/erp/record-mappings';
import { ErpCrmMappingBody, ErpCrmMappingListQuery } from '@/app-layer/schemas/erp/master-records.schemas';

/** ERP's explicit mappings to CRM records (P14.1): the only way ERP names a CRM record. */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_accounting.view', async (req: NextRequest, _routeArgs, ctx) => {
        const query = ErpCrmMappingListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse({ items: await listErpCrmMappings(ctx, { crmEntity: query.crmEntity, includeEnded: query.includeEnded === 'true' }) });
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_accounting.records_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = ErpCrmMappingBody.parse(await req.json());
        const result = await mapErpCrmRecord(ctx, body);
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
