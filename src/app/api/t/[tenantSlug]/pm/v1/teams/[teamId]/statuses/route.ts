/**
 * PM public API v1: `/teams/[teamId]/statuses` (GET).
 *
 * (Islestone module A37b; Islestone's route of the same path, same licensor.)
 * The door is `withPmApiKey`; the answers are in `src/lib/pm/api/v1/routes.ts`.
 */
import { listWorkflowStates } from '@/app-layer/usecases/pm/workflow-state';
import { withApiErrorHandling } from '@/lib/errors/api';
import { withPmApiKey } from '@/lib/pm/api/v1/context';
import { parseQuery } from '@/lib/pm/api/v1/query';
import { ArchivedQuery } from '@/lib/pm/api/v1/schemas';
import { serializeStatus } from '@/lib/pm/api/v1/serialize';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; teamId: string }>(
        'pm_projects.view',
        withPmApiKey<{ tenantSlug: string; teamId: string }>('pm:read', async (req, { params, ctx }) => {
            const q = parseQuery(req, ArchivedQuery);
            const rows = await listWorkflowStates(ctx, params.teamId, { includeArchived: q.archived === 'true' });
            return { items: rows.map((s, i) => serializeStatus(s, i)) };
        }),
    ),
    { rateLimit: false },
);
