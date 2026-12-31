/**
 * POST /api/t/{slug}/admin/notes-vault/import: begin an import with the chosen
 * folders and the number of notes that will be sent. It replaces a running one.
 *
 * The usecase checks the body, so its shape is written once.
 */
import { startNotesImport, type StartNotesImportInput } from '@/app-layer/usecases/notes-vault';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { readJsonCapped } from '@/lib/http/read-json-capped';
import { requirePermission } from '@/lib/security/permission-middleware';

/** Every folder an administrator may choose, each with the longest path. */
const MAX_REQUEST_BYTES = 512 * 1024;

export const POST = withApiErrorHandling(
    requirePermission('admin.manage', async (req, _args, ctx) => {
        const body = (await readJsonCapped(req, MAX_REQUEST_BYTES)) as StartNotesImportInput;
        return jsonResponse(await startNotesImport(ctx, body), { status: 201 });
    }),
    // One import is up to 42 requests, so it has a budget of its own.
    { rateLimit: { scope: 'notes-import' } },
);
