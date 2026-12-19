/**
 * `/api/t/:slug/admin/agent-builder/agents/:agentId/status` (Inflect Business
 * P11.3c): switch a builder agent on or off, the register's own two moves.
 * Switching on asks everything activation asks: a classified AI system, a
 * scored agent, no kill in force.
 */
import { NextRequest } from 'next/server';

import { SetAgentLifecycleSchema } from '@/app-layer/schemas/agent-registry.schemas';
import { setBuilderAgentStatus } from '@/app-layer/usecases/agent-builder';
import { parseJsonBody } from '@/lib/validation/route';
import { whenAgentProfilesEnabled } from '@/lib/agentic/agent-profile-flag';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

type Params = { tenantSlug: string; agentId: string };

export const POST = withApiErrorHandling(
    whenAgentProfilesEnabled(
        requirePermission<Params>('admin.agent_registry', async (req: NextRequest, { params }, ctx) => {
            const { agentId } = await params;
            const { status } = await parseJsonBody(req, SetAgentLifecycleSchema);
            return jsonResponse(await setBuilderAgentStatus(ctx, agentId, status));
        }),
    ),
);
