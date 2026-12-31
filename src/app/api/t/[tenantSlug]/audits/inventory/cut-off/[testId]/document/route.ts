import { NextRequest } from 'next/server';
import { findCutoffDocument } from '@/app-layer/usecases/audit-inventory-cutoff';
import { CutoffNumberQuerySchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; testId: string };

/** The documents of one number and way anywhere in the file: what a document from the paper is looked for in. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('audits.view', async (req: NextRequest, { params }, ctx) => {
        const { testId } = await params;
        const query = CutoffNumberQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await findCutoffDocument(ctx, testId, query));
    }),
);
