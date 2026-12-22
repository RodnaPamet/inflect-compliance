/**
 * PM public API v1: `/workspace` (GET).
 *
 * (Islestone module A37b; Islestone's route of the same path, same licensor.)
 * The door is `withPmApiKey`; the answers are in `src/lib/pm/api/v1/routes.ts`.
 */
import { getApiWorkspace } from '@/app-layer/usecases/pm/api-v1';
import { withApiErrorHandling } from '@/lib/errors/api';
import { withPmApiKey } from '@/lib/pm/api/v1/context';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    requirePermission(
        'pm.view',
        withPmApiKey('any', async (_req, { ctx }) => getApiWorkspace(ctx)),
    ),
    { rateLimit: false },
);
