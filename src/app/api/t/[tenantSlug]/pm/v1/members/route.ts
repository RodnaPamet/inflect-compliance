/**
 * PM public API v1: `/members` (GET).
 *
 * (Islestone module A37b; Islestone's route of the same path, same licensor.)
 * The door is `withPmApiKey`; the answers are in `src/lib/pm/api/v1/routes.ts`.
 */
import { listApiMembers } from '@/app-layer/usecases/pm/api-v1';
import { withApiErrorHandling } from '@/lib/errors/api';
import { withPmApiKey } from '@/lib/pm/api/v1/context';
import { serializeMember } from '@/lib/pm/api/v1/serialize';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    requirePermission(
        'pm_projects.view',
        withPmApiKey('pm:read', async (_req, { ctx }) => ({ items: (await listApiMembers(ctx)).map(serializeMember) })),
    ),
    { rateLimit: false },
);
