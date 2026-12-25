/**
 * POST /api/t/{slug}/admin/notes-vault/import/finish: close the import. Notes it
 * did not bring are removed; when that is more than half of them, `confirmRemoval`
 * names the exact number.
 */
import { finishNotesImport, type FinishNotesImportInput } from '@/app-layer/usecases/notes-vault';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { readJsonCapped } from '@/lib/http/read-json-capped';
import { requirePermission } from '@/lib/security/permission-middleware';

export const POST = withApiErrorHandling(
    requirePermission('admin.manage', async (req, _args, ctx) => {
        const body = (await readJsonCapped(req, 4 * 1024)) as FinishNotesImportInput;
        return jsonResponse(await finishNotesImport(ctx, body));
    }),
    { rateLimit: { scope: 'notes-import' } },
);
