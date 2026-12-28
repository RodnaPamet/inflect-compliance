/**
 * "Export everything" (Islestone module 8.3a). GET (`pm.export`) answers the
 * workspace's last exports and whether another may be asked for; POST (`pm.export`)
 * asks for one, which the job `pm-workspace-export` makes: one a day for a
 * workspace (409 `EXPORT_DAILY`), one at a time (409 `EXPORT_UNDER_WAY`), by a
 * signed-in person alone (403 `NOT_A_PERSON`). A 404 while the deployment's
 * `PM_WORKSPACE_EXPORT` is closed.
 */
import type { NextRequest } from 'next/server';

import { listWorkspaceExports, requestWorkspaceExport } from '@/app-layer/usecases/pm/workspace-export';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(requirePermission<{ tenantSlug: string }>('pm.export', async (_req: NextRequest, _args, ctx) => jsonResponse(await listWorkspaceExports(ctx))));

export const POST = withApiErrorHandling(requirePermission<{ tenantSlug: string }>('pm.export', async (_req: NextRequest, _args, ctx) => jsonResponse(await requestWorkspaceExport(ctx), { status: 202 })));
