/**
 * PM public API v1: `/projects/[projectId]` (GET).
 *
 * (Islestone module A37b; Islestone's route of the same path, same licensor.)
 * The door is `withPmApiKey`; the answers are in `src/lib/pm/api/v1/routes.ts`.
 */
import { getProject } from '@/app-layer/usecases/pm/project';
import { withApiErrorHandling } from '@/lib/errors/api';
import { withPmApiKey } from '@/lib/pm/api/v1/context';
import { serializeProject } from '@/lib/pm/api/v1/serialize';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>(
        'pm_projects.view',
        withPmApiKey<{ tenantSlug: string; projectId: string }>('pm:read', async (_req, { params, ctx }) => serializeProject(await getProject(ctx, params.projectId))),
    ),
    { rateLimit: false },
);
