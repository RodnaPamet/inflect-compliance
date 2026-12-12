/**
 * POST /api/t/[tenantSlug]/client/requests/[requestId]/submit — the company's
 * answer goes to the auditors (Infleqt Audit 3b): at least one item, or a note.
 */
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { getClientCtx } from '@/app-layer/context';
import { submitClientEvidenceRequest } from '@/app-layer/usecases/client-evidence-requests';
import { EVIDENCE_REQUEST_TEXT_MAX } from '@/lib/audit-evidence-requests/rules';
import { parseJsonBody } from '@/lib/validation/route';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; requestId: string };

const SubmitSchema = z.object({ responseNote: z.string().max(EVIDENCE_REQUEST_TEXT_MAX).optional().nullable() }).strict();

export const POST = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) => {
    const p = await params;
    const ctx = await getClientCtx(p, req);
    const body = await parseJsonBody(req, SubmitSchema);
    return jsonResponse(await submitClientEvidenceRequest(ctx, p.requestId, body));
});
