import { NextRequest } from 'next/server';
import { getCutoffTest, setCutoffTestAside } from '@/app-layer/usecases/audit-inventory-cutoff';
import { SetInventoryRunAsideSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; testId: string };

/** A cut-off test: its window, what was in scope, what was checked and concluded (Infleqt Audit 7e). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('audits.view', async (_req: NextRequest, { params }, ctx) => {
        const { testId } = await params;
        return jsonResponse(await getCutoffTest(ctx, testId));
    }),
);

/** Set it aside. Nothing else of it is changed. */
export const PATCH = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { testId } = await params;
        const body = await parseJsonBody(req, SetInventoryRunAsideSchema);
        return jsonResponse(await setCutoffTestAside(ctx, testId, body));
    }),
);
