/**
 * The workspace's file usage (Islestone module A31a; Islestone's `file-usage`
 * route, sub-phase 4.4a, same licensor; its owner decision 453): GET
 * (`pm_admin.view`) answers the stored and reserved bytes, the total in force,
 * and whether this deployment has a store and a scanner. A 404 while the
 * deployment's `PM_FILES` is closed.
 */
import type { NextRequest } from 'next/server';

import { getFileUsage } from '@/app-layer/usecases/pm/file-settings';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenPmFilesOpen } from '@/lib/pm/files/http';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    whenPmFilesOpen(requirePermission<{ tenantSlug: string }>('pm_admin.view', async (_req: NextRequest, _args, ctx) => jsonResponse(await getFileUsage(ctx)))),
);
