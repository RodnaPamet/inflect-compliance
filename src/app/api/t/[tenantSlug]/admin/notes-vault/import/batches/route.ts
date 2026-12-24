/**
 * POST /api/t/{slug}/admin/notes-vault/import/batches: send the next notes of the
 * running import. Each note gets its own answer, and a batch sent again counts once.
 */
import { addNotesBatch, type AddNotesBatchInput } from '@/app-layer/usecases/notes-vault';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { readJsonCapped } from '@/lib/http/read-json-capped';
import { NOTES_BATCH_MAX_REQUEST_BYTES } from '@/lib/knowledge/notes-vault';
import { requirePermission } from '@/lib/security/permission-middleware';

export const POST = withApiErrorHandling(
    requirePermission('admin.manage', async (req, _args, ctx) => {
        const body = (await readJsonCapped(req, NOTES_BATCH_MAX_REQUEST_BYTES)) as AddNotesBatchInput;
        return jsonResponse(await addNotesBatch(ctx, body));
    }),
    { rateLimit: { scope: 'notes-import' } },
);
