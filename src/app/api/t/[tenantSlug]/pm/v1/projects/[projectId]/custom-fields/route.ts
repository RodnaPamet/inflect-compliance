/**
 * PM public API v1: `/projects/[projectId]/custom-fields` (GET).
 *
 * (Islestone module A37b; Islestone's route of the same path, same licensor.)
 * The door is `withPmApiKey`; the answers are in `src/lib/pm/api/v1/routes.ts`.
 */
import { listCustomFields } from '@/app-layer/usecases/pm/custom-field';
import { withApiErrorHandling } from '@/lib/errors/api';
import { withPmApiKey } from '@/lib/pm/api/v1/context';
import { parseQuery } from '@/lib/pm/api/v1/query';
import { ArchivedQuery } from '@/lib/pm/api/v1/schemas';
import { serializeCustomField } from '@/lib/pm/api/v1/serialize';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>(
        'pm_projects.view',
        withPmApiKey<{ tenantSlug: string; projectId: string }>('pm:read', async (req, { params, ctx }) => {
            const q = parseQuery(req, ArchivedQuery);
            const rows = await listCustomFields(ctx, params.projectId, { includeArchived: q.archived === 'true' });
            return { items: rows.map(serializeCustomField) };
        }),
    ),
    { rateLimit: false },
);
