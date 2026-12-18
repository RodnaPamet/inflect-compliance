import { NextRequest } from 'next/server';
import { addRequestTag } from '@/app-layer/usecases/evidence-request-tags';
import { parseJsonBody } from '@/lib/validation/route';
import { EvidenceRequestTagSchema } from '@/lib/schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; requestId: string };

/** Put a typed tag on a request (Infleqt Audit 4Uh). One it carries already is returned as it is. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { requestId } = await params;
        const body = await parseJsonBody(req, EvidenceRequestTagSchema);
        return jsonResponse(await addRequestTag(ctx, requestId, body.label), { status: 201 });
    }),
);
