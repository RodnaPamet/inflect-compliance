import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { previewCrmInvoiceHandoff } from '@/app-layer/usecases/crm/invoice-handoffs';
import { CrmInvoiceHandoffPreviewBody } from '@/app-layer/schemas/crm/invoice-intent.schemas';

/**
 * What a handoff of these entries would hold now (P07.1): one row per id in
 * the order given, included or excluded with a reason, and the totals per
 * currency. Writes nothing.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.finance_review', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmInvoiceHandoffPreviewBody);
        return jsonResponse(await previewCrmInvoiceHandoff(ctx, body));
    }),
);
