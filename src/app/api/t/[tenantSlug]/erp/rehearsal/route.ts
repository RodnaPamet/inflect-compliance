import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { markErpRehearsal, readErpRehearsal } from '@/app-layer/usecases/erp/cutover/rehearsal';
import { ErpRehearsalMarkBody } from '@/app-layer/schemas/erp/parallel.schemas';

/** Whether this workspace is a rehearsal (P27.2). */
export const GET = withApiErrorHandling(
    requirePermission('erp_accounting.view', async (_req: NextRequest, _args, ctx) => jsonResponse(await readErpRehearsal(ctx))),
);

/** Say that this workspace is a rehearsal, for good: its owner, before the first book (P27.2). */
export const POST = withApiErrorHandling(
    requirePermission('erp_accounting.accounting_approve', async (req: NextRequest, _args, ctx) => {
        ErpRehearsalMarkBody.parse(await req.json());
        const result = await markErpRehearsal(ctx);
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
