import { NextRequest } from 'next/server';
import { listInventoryFollowUps, raiseInventoryFollowUp } from '@/app-layer/usecases/audit-inventory-follow-ups';
import { InventoryFollowUpsQuerySchema, RaiseInventoryFollowUpSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/** What raised a finding or a request, or everything raised in an audit (Infleqt Audit 7f). */
export const GET = withApiErrorHandling(
    requirePermission('audits.view', async (req: NextRequest, _routeArgs, ctx) => {
        const query = InventoryFollowUpsQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listInventoryFollowUps(ctx, query));
    }),
);

/** Raise up to 50 inventory exceptions as one finding, or ask the client about them in one draft request. */
export const POST = withApiErrorHandling(
    requirePermission('audits.fieldwork', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, RaiseInventoryFollowUpSchema);
        const raised = await raiseInventoryFollowUp(ctx, body);
        return jsonResponse(raised, { status: raised.replayed ? 200 : 201 });
    }),
);
