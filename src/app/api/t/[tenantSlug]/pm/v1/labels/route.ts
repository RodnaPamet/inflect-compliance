/**
 * PM public API v1: `/labels` (GET).
 *
 * (Islestone module A37b; Islestone's route of the same path, same licensor.)
 * The door is `withPmApiKey`; the answers are in `src/lib/pm/api/v1/routes.ts`.
 */
import { listLabels } from '@/app-layer/usecases/pm/label';
import { withApiErrorHandling } from '@/lib/errors/api';
import { withPmApiKey } from '@/lib/pm/api/v1/context';
import { parseQuery } from '@/lib/pm/api/v1/query';
import { LabelListQuery } from '@/lib/pm/api/v1/schemas';
import { serializeLabel } from '@/lib/pm/api/v1/serialize';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    requirePermission(
        'pm_projects.view',
        withPmApiKey('pm:read', async (req, { ctx }) => {
            const q = parseQuery(req, LabelListQuery);
            return { items: (await listLabels(ctx, { teamId: q.teamId })).map(serializeLabel) };
        }),
    ),
    { rateLimit: false },
);
