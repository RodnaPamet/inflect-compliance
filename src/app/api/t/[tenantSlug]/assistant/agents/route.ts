import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listAskableAgents } from '@/app-layer/usecases/askable-agents';

/**
 * The agents a person may put a question to from the assistant.
 *
 * `controls.view`, the key `POST /agents/questions` takes: whoever may ask may
 * see whom. The answer is names and ids only, because the asker need not hold
 * the register's key.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('controls.view', async (_req, _routeArgs, ctx) =>
        jsonResponse(await listAskableAgents(ctx)),
    ),
);
