/**
 * PM public API v1: `/projects` (GET).
 *
 * (Islestone module A37b; Islestone's route of the same path, same licensor.)
 * The door is `withPmApiKey`; the answers are in `src/lib/pm/api/v1/routes.ts`.
 */
import { listProjects } from '@/app-layer/usecases/pm/project';
import { withApiErrorHandling } from '@/lib/errors/api';
import { withPmApiKey } from '@/lib/pm/api/v1/context';
import { parseQuery } from '@/lib/pm/api/v1/query';
import { ProjectListQuery } from '@/lib/pm/api/v1/schemas';
import { serializeProject } from '@/lib/pm/api/v1/serialize';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    requirePermission(
        'pm_projects.view',
        withPmApiKey('pm:read', async (req, { ctx }) => {
            const q = parseQuery(req, ProjectListQuery);
            const rows = await listProjects(ctx, { teamId: q.teamId, includeArchived: q.archived === 'true' });
            return { items: rows.map(serializeProject) };
        }),
    ),
    { rateLimit: false },
);
