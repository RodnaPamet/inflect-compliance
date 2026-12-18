import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { badRequest } from '@/lib/errors/types';
import { CrmStockLinkListQuery, CrmStockLinkSetBody } from '@/app-layer/schemas/crm/stock.schemas';
import { listCrmStockLinks, setCrmStockLink } from '@/app-layer/usecases/crm/stock-links';

/** The connection's item links, effective first (P10.2). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, connectionId: string }>('crm.team_manage', async (req: NextRequest, { params }, ctx) => {
        const query = CrmStockLinkListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listCrmStockLinks(ctx, params.connectionId, query));
    }),
);

/**
 * Link a product to one of the stock system's items, or unlink it, naming
 * the effective link replaced. The item is read from the provider first; 409
 * `CRM_STOCK_LINK_CHANGED` with the current link, 409 `CRM_STOCK_ITEM_TAKEN`;
 * the same command again answers the first result (200).
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, connectionId: string }>('crm.team_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmStockLinkSetBody);
        const commandId = body.commandId ?? req.headers.get('idempotency-key') ?? undefined;
        if (!commandId) {
            throw badRequest('Send a command id with the change, in the body or the Idempotency-Key header.', {
                reason: 'CRM_COMMAND_ID_REQUIRED',
            });
        }
        const result = await setCrmStockLink(ctx, params.connectionId, { ...body, commandId });
        return jsonResponse(result, { status: result.replayed || result.outcome === 'UNCHANGED' ? 200 : 201 });
    }),
);
