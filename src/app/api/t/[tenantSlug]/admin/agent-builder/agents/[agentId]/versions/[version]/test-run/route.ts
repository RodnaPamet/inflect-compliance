/**
 * `/api/t/:slug/admin/agent-builder/agents/:agentId/versions/:version/test-run`
 * (Inflect Business P11.3c): the profile's own read-only Test run of one
 * version, for a builder agent, started by a signed-in person.
 */
import { NextRequest } from 'next/server';

import { AgentProfileVersionParamSchema } from '@/app-layer/schemas/agent-profile.schemas';
import { startBuilderAgentTestRun } from '@/app-layer/usecases/agent-builder';
import { whenAgentProfilesEnabled } from '@/lib/agentic/agent-profile-flag';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

type Params = { tenantSlug: string; agentId: string; version: string };

export const POST = withApiErrorHandling(
    whenAgentProfilesEnabled(
        requirePermission<Params>('admin.agent_registry', async (_req: NextRequest, { params }, ctx) => {
            const { agentId, version } = await params;
            const started = await startBuilderAgentTestRun(ctx, agentId, AgentProfileVersionParamSchema.parse(version));
            return jsonResponse(started, { status: 201 });
        }),
    ),
);
