import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { CrmAccountingProviderRecordsQuery } from '@/app-layer/schemas/crm/accounting.schemas';
import { listCrmAccountingProviderRecords } from '@/app-layer/usecases/crm/accounting-links';

/**
 * One page of the book's customers or items, each with the link holding it
 * and a suggestion a person may confirm (P07.2). A book that cannot be read
 * answers 200 with `failure` set, never an empty page.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, connectionId: string }>('crm.finance_review', async (req: NextRequest, { params }, ctx) => {
        const query = CrmAccountingProviderRecordsQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listCrmAccountingProviderRecords(ctx, params.connectionId, query));
    }),
);
