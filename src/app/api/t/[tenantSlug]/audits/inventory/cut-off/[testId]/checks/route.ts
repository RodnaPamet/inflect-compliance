import { NextRequest } from 'next/server';
import { recordCutoffCheck } from '@/app-layer/usecases/audit-inventory-cutoff';
import { RecordCutoffCheckSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; testId: string };

/** Record the day the goods of one document moved, or that its paper was not produced. A correction is another check. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { testId } = await params;
        const body = await parseJsonBody(req, RecordCutoffCheckSchema);
        return jsonResponse(await recordCutoffCheck(ctx, testId, body), { status: 201 });
    }),
);
