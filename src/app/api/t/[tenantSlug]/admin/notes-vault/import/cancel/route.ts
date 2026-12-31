/**
 * POST /api/t/{slug}/admin/notes-vault/import/cancel: stop the running import and
 * delete the new notes it brought.
 *
 * On the ordinary request budget: an import that used up its own can still be stopped.
 */
import { cancelNotesImport, type CancelNotesImportInput } from '@/app-layer/usecases/notes-vault';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { readJsonCapped } from '@/lib/http/read-json-capped';
import { requirePermission } from '@/lib/security/permission-middleware';

export const POST = withApiErrorHandling(
    requirePermission('admin.manage', async (req, _args, ctx) => {
        const body = (await readJsonCapped(req, 4 * 1024)) as CancelNotesImportInput;
        return jsonResponse(await cancelNotesImport(ctx, body));
    }),
);
