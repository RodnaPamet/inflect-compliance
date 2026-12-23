import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { readModuleAgentUsage } from '@/app-layer/usecases/module-agent-usage';

/**
 * How agents use each module the workspace holds (Inflect Business P12.3c;
 * U25), for the AI features page: per module, its agent tools, the agents
 * granted one, the tool calls and the proposals of the last 30 days. Counts
 * only. A Platform route, so it answers for every module on one engine.
 *
 *   GET …/admin/module-agent-usage
 *
 * `admin.view`: every administrator reads it, as they read the engine gate.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('admin.view', async (_req: NextRequest, _args, ctx) =>
        jsonResponse(await readModuleAgentUsage(ctx)),
    ),
);
