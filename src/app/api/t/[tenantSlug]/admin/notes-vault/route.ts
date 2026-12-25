/**
 * GET    /api/t/{slug}/admin/notes-vault: what the workspace's notes vault holds,
 *        where an import stands, and whether search covers notes.
 * DELETE /api/t/{slug}/admin/notes-vault: delete the vault and every note in it.
 *
 * The usecase refuses an API key, an agent and a job.
 */
import { deleteNotesVault, readNotesVault } from '@/app-layer/usecases/notes-vault';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    requirePermission('admin.manage', async (_req, _args, ctx) =>
        jsonResponse(await readNotesVault(ctx), { headers: { 'Cache-Control': 'no-store' } }),
    ),
);

export const DELETE = withApiErrorHandling(
    requirePermission('admin.manage', async (_req, _args, ctx) => jsonResponse(await deleteNotesVault(ctx))),
);
