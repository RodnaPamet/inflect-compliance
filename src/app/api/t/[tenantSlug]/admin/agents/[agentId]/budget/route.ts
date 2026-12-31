/**
 * `/api/t/:slug/admin/agents/:agentId/budget`: ONE agent's own monthly token
 * budget (Islestone module 6.3f), the sibling of `…/admin/agents/budget`, which
 * is the workspace's. Same key and same shape: `budget: null` clears it,
 * `budget: 0` refuses every run of the agent, and one above 0 and below a
 * single run's ceiling is refused.
 *
 * There is no GET: the agent's own read carries the budget with what was used
 * of it (`monthlyTokens` of `…/admin/agents/:agentId`).
 */
import { NextRequest } from 'next/server';

import { SetAgentTokenBudgetSchema } from '@/app-layer/schemas/agent-registry.schemas';
import { setAgentMonthlyTokenBudget } from '@/app-layer/usecases/agent-registry';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string; agentId: string };

export const PATCH = withApiErrorHandling(
    requirePermission<Params>('admin.agent_registry', async (req: NextRequest, { params }, ctx) => {
        const { agentId } = await params;
        const input = await parseJsonBody(req, SetAgentTokenBudgetSchema);
        return jsonResponse(await setAgentMonthlyTokenBudget(ctx, agentId, input));
    }),
);
