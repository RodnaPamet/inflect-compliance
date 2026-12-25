/**
 * PM public API v1: `/projects/[projectId]/milestones` (GET).
 *
 * (Islestone module A37b; Islestone's route of the same path, same licensor.)
 * The door is `withPmApiKey`; the answers are in `src/lib/pm/api/v1/routes.ts`.
 */
import { listMilestones } from '@/app-layer/usecases/pm/milestone';
import { withApiErrorHandling } from '@/lib/errors/api';
import { withPmApiKey } from '@/lib/pm/api/v1/context';
import { serializeMilestone } from '@/lib/pm/api/v1/serialize';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>(
        'pm_projects.view',
        withPmApiKey<{ tenantSlug: string; projectId: string }>('pm:read', async (_req, { params, ctx }) => ({
            items: (await listMilestones(ctx, params.projectId)).map(serializeMilestone),
        })),
    ),
    { rateLimit: false },
);
