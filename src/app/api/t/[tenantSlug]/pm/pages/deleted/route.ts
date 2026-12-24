/**
 * A tree's Deleted list (GET, `?scope=workspace` or `?projectId=`): each
 * deleted group's root, newest first, with the group's size. (Islestone module
 * A24; Islestone's route of the same path, sub-phase 4.1a, same licensor.)
 * Under `pm_pages.delete`, the key that restores; the usecase asks the module
 * gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { listDeletedPages, treeRefOf } from '@/app-layer/usecases/pm/page';
import { DeletedPagesQuerySchema } from '@/app-layer/schemas/pm/page.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_pages.delete', async (req: NextRequest, _args, ctx) => {
        const query = DeletedPagesQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listDeletedPages(ctx, treeRefOf(query)));
    }),
);
