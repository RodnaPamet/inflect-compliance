import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { unlinkErpCrmMapping } from '@/app-layer/usecases/erp/record-mappings';

/** End an ERP-CRM mapping in force (P14.1). */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; mappingId: string }>('erp_accounting.records_manage', async (_req: NextRequest, { params }, ctx) => {
        const { mappingId } = await params;
        return jsonResponse(await unlinkErpCrmMapping(ctx, mappingId));
    }),
);
