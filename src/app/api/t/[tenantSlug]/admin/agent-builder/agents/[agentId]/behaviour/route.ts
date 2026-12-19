/**
 * `/api/t/:slug/admin/agent-builder/agents/:agentId/behaviour` (Inflect
 * Business P11.3c): save a builder agent's behaviour again. Grants any module
 * tool it names that the agent does not hold yet, writes a new profile version
 * (the first, if the build stopped short of it) and submits it. The version
 * in force keeps running until a second person approves the new one.
 */
import { NextRequest } from 'next/server';

import { saveBuilderBehaviour } from '@/app-layer/usecases/agent-builder';
import { whenAgentProfilesEnabled } from '@/lib/agentic/agent-profile-flag';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

type Params = { tenantSlug: string; agentId: string };

export const POST = withApiErrorHandling(
    whenAgentProfilesEnabled(
        requirePermission<Params>('admin.agent_registry', async (req: NextRequest, { params }, ctx) => {
            const { agentId } = await params;
            return jsonResponse(await saveBuilderBehaviour(ctx, agentId, await req.json()), { status: 201 });
        }),
    ),
);
