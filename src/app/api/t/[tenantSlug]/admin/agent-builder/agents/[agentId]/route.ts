/**
 * `/api/t/:slug/admin/agent-builder/agents/:agentId` (Inflect Business
 * P11.3c): one builder agent, with its profile as the Behaviour view reads
 * it. An agent that is not the builder's (one holding a legacy or external
 * tool, an auditor, a retired one) is a 404.
 */
import { NextRequest } from 'next/server';

import { getBuilderAgent } from '@/app-layer/usecases/agent-builder';
import { whenAgentProfilesEnabled } from '@/lib/agentic/agent-profile-flag';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

type Params = { tenantSlug: string; agentId: string };

export const GET = withApiErrorHandling(
    whenAgentProfilesEnabled(
        requirePermission<Params>('admin.agent_registry', async (_req: NextRequest, { params }, ctx) => {
            const { agentId } = await params;
            return jsonResponse(await getBuilderAgent(ctx, agentId));
        }),
    ),
);
