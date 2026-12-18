import { NextRequest } from 'next/server';
import { addRequestNote, listRequestNotes } from '@/app-layer/usecases/evidence-request-notes';
import { parseJsonBody } from '@/lib/validation/route';
import { EvidenceRequestNoteSchema } from '@/lib/schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; requestId: string };

/** The firm's notes on a request (Infleqt Audit 4Ue), oldest first. Fieldwork only. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (_req: NextRequest, { params }, ctx) => {
        const { requestId } = await params;
        return jsonResponse(await listRequestNotes(ctx, requestId));
    }),
);

/** Add a note, as the caller. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { requestId } = await params;
        const body = await parseJsonBody(req, EvidenceRequestNoteSchema);
        return jsonResponse(await addRequestNote(ctx, requestId, body.text), { status: 201 });
    }),
);
