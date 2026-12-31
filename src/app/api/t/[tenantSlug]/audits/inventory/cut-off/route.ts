import { NextRequest } from 'next/server';
import { listCutoffTests, makeCutoffTest } from '@/app-layer/usecases/audit-inventory-cutoff';
import { CutoffTestsQuerySchema, MakeCutoffTestSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/** The cut-off tests of an audit, and what another can be made with (Infleqt Audit 7e). */
export const GET = withApiErrorHandling(
    requirePermission('audits.view', async (req: NextRequest, _routeArgs, ctx) => {
        const query = CutoffTestsQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listCutoffTests(ctx, query.auditId));
    }),
);

/** Make a cut-off test of a file of movements: its window and what is in it, frozen. */
export const POST = withApiErrorHandling(
    requirePermission('audits.fieldwork', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, MakeCutoffTestSchema);
        return jsonResponse(await makeCutoffTest(ctx, body), { status: 201 });
    }),
);
