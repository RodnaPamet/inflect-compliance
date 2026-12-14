import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { deleteCrmPrivateNote, updateCrmPrivateNote } from '@/app-layer/usecases/crm/private-notes';
import { CrmPrivateNoteUpdateBody } from '@/app-layer/schemas/crm/task.schemas';

/**
 * Rewrite or remove one of the caller's own private notes. Somebody else's
 * note is a 404: whether it exists is theirs to know.
 */
export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, noteId: string }>('crm.accounts_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmPrivateNoteUpdateBody);
        return jsonResponse(await updateCrmPrivateNote(ctx, params.noteId, body.text));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, noteId: string }>('crm.accounts_manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await deleteCrmPrivateNote(ctx, params.noteId));
    }),
);
