/**
 * `/api/t/:slug/admin/agent-builder/agents/:agentId/versions/:version/approve`
 * (Inflect Business P11.3c): the profile's own approval, for a builder agent.
 * A person other than the version's author, naming the instructions hash they
 * read.
 */
import { NextRequest } from 'next/server';

import {
    AgentProfileVersionParamSchema,
    ApproveAgentProfileVersionSchema,
} from '@/app-layer/schemas/agent-profile.schemas';
import { approveBuilderAgentVersion } from '@/app-layer/usecases/agent-builder';
import { parseJsonBody } from '@/lib/validation/route';
import { whenAgentProfilesEnabled } from '@/lib/agentic/agent-profile-flag';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

type Params = { tenantSlug: string; agentId: string; version: string };

export const POST = withApiErrorHandling(
    whenAgentProfilesEnabled(
        requirePermission<Params>('admin.agent_registry', async (req: NextRequest, { params }, ctx) => {
            const { agentId, version } = await params;
            const body = await parseJsonBody(req, ApproveAgentProfileVersionSchema);
            return jsonResponse(
                await approveBuilderAgentVersion(ctx, agentId, AgentProfileVersionParamSchema.parse(version), body),
            );
        }),
    ),
);
