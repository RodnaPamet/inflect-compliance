/**
 * `/api/t/:slug/admin/agents/:agentId/profile/personas` — start an agent's
 * profile from a persona (agent personas, Step 3). GET lists Inflect's personas
 * with the tools this agent is not granted; POST adopts one as the profile's
 * first version, at DRAFT, authored by the caller.
 *
 * `admin.agent_registry`, the profile's own key; adopting also takes a signed-in
 * person, in the usecase. With `AGENT_PROFILES` off it answers 404 before the
 * permission check, and while `AGENT_PERSONAS_ACTIVE` is false the usecase
 * answers 404.
 */
import { NextRequest } from 'next/server';

import { AdoptAgentPersonaSchema } from '@/app-layer/schemas/agent-profile.schemas';
import { adoptPersona, listPersonasForAgent } from '@/app-layer/usecases/agent-persona-adoption';
import { whenAgentProfilesEnabled } from '@/lib/agentic/agent-profile-flag';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

type Params = { tenantSlug: string; agentId: string };

export const GET = withApiErrorHandling(
    whenAgentProfilesEnabled(
        requirePermission<Params>('admin.agent_registry', async (_req: NextRequest, { params }, ctx) => {
            const { agentId } = await params;
            return jsonResponse(await listPersonasForAgent(ctx, agentId));
        }),
    ),
);

export const POST = withApiErrorHandling(
    whenAgentProfilesEnabled(
        requirePermission<Params>('admin.agent_registry', async (req: NextRequest, { params }, ctx) => {
            const { agentId } = await params;
            const body = AdoptAgentPersonaSchema.parse(await req.json());
            return jsonResponse(await adoptPersona(ctx, agentId, body), { status: 201 });
        }),
    ),
);
