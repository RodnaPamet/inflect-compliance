/**
 * PM public API v1: `/cycles` (GET).
 *
 * (Islestone module A37b; Islestone's route of the same path, same licensor.)
 * The door is `withPmApiKey`; the answers are in `src/lib/pm/api/v1/routes.ts`.
 */
import { listCycles } from '@/app-layer/usecases/pm/cycle';
import { withApiErrorHandling } from '@/lib/errors/api';
import { withPmApiKey } from '@/lib/pm/api/v1/context';
import { parseQuery } from '@/lib/pm/api/v1/query';
import { CycleListQuery } from '@/lib/pm/api/v1/schemas';
import { serializeCycle } from '@/lib/pm/api/v1/serialize';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    requirePermission(
        'pm_cycles.view',
        withPmApiKey('pm:read', async (req, { ctx }) => {
            const q = parseQuery(req, CycleListQuery);
            return { items: (await listCycles(ctx, { teamId: q.teamId, status: q.status })).map(serializeCycle) };
        }),
    ),
    { rateLimit: false },
);
