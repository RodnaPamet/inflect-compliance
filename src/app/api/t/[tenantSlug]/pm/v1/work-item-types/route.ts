/**
 * PM public API v1: `/work-item-types` (GET).
 *
 * (Islestone module A37b; Islestone's route of the same path, same licensor.)
 * The door is `withPmApiKey`; the answers are in `src/lib/pm/api/v1/routes.ts`.
 */
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { withApiErrorHandling } from '@/lib/errors/api';
import { withPmApiKey } from '@/lib/pm/api/v1/context';
import { parseQuery } from '@/lib/pm/api/v1/query';
import { ArchivedQuery } from '@/lib/pm/api/v1/schemas';
import { serializeWorkItemType } from '@/lib/pm/api/v1/serialize';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    requirePermission(
        'pm_projects.view',
        withPmApiKey('pm:read', async (req, { ctx }) => {
            const q = parseQuery(req, ArchivedQuery);
            return { items: (await listWorkItemTypes(ctx, { includeArchived: q.archived === 'true' })).map(serializeWorkItemType) };
        }),
    ),
    { rateLimit: false },
);
