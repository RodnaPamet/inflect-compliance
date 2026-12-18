import { NextRequest } from 'next/server';
import { deleteRequestNote, editRequestNote } from '@/app-layer/usecases/evidence-request-notes';
import { parseJsonBody } from '@/lib/validation/route';
import { EvidenceRequestNoteSchema } from '@/lib/schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; requestId: string; noteId: string };

/** Its author changes a note (Infleqt Audit 4Ue). */
export const PATCH = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { requestId, noteId } = await params;
        const body = await parseJsonBody(req, EvidenceRequestNoteSchema);
        return jsonResponse(await editRequestNote(ctx, requestId, noteId, body.text));
    }),
);

/** Its author deletes a note. */
export const DELETE = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (_req: NextRequest, { params }, ctx) => {
        const { requestId, noteId } = await params;
        return jsonResponse(await deleteRequestNote(ctx, requestId, noteId));
    }),
);
