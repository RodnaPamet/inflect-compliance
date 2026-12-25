/**
 * `/api/t/:slug/admin/agents/:agentId/tools/automatic`: whether the agent may use
 * one of its proposing tools without an approval (Islestone module 6.3e).
 *
 * POST turns it on and takes the OWNER's key; DELETE turns it off and takes the
 * key that grants and revokes tools. The two rules in `ROUTE_PERMISSIONS` are
 * split by method for that, and stand above the `admin/agents` catch-all.
 *
 * There is no GET: the tools list (`../route.ts`) says it with each grant. DELETE
 * takes the tool's name from `?tool=`, as a revoke does.
 */
import { NextRequest } from 'next/server';

import { letAgentToolWriteAutomatically, stopAgentToolWritingAutomatically } from '@/app-layer/usecases/agent-tool-automatic';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { badRequest } from '@/lib/errors/types';
import { requirePermission } from '@/lib/security/permission-middleware';

type Params = { tenantSlug: string; agentId: string };

export const POST = withApiErrorHandling(
    requirePermission<Params>('admin.owner_management', async (req: NextRequest, { params }, ctx) => {
        const { agentId } = await params;
        return jsonResponse(await letAgentToolWriteAutomatically(ctx, agentId, await req.json()));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<Params>('admin.agent_tool_exposure', async (req: NextRequest, { params }, ctx) => {
        const { agentId } = await params;
        const toolName = req.nextUrl.searchParams.get('tool');
        if (!toolName) throw badRequest('A `tool` query parameter is required');
        return jsonResponse(await stopAgentToolWritingAutomatically(ctx, agentId, toolName));
    }),
);
