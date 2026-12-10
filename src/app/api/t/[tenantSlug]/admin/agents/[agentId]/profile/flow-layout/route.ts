/**
 * `/api/t/:slug/admin/agents/:agentId/profile/flow-layout` — where the boxes of
 * an agent's flow sit on the canvas editor (Phase 3.2 of
 * `docs/ai-architecture/langflow.md`; owner decisions 2026-12-10).
 *
 * LAYOUT, never logic: GET reads the profile's saved layout, PUT replaces it.
 * Neither touches a version; the flow is changed only by the version route,
 * as a DRAFT a second person approves. `admin.agent_registry`, the editor's
 * key; with agent profiles off it answers 404 before the permission check.
 */
import { NextRequest } from 'next/server';

import {
    getAgentFlowLayout,
    saveAgentFlowLayout,
    SaveAgentFlowLayoutSchema,
} from '@/app-layer/usecases/agent-profile-flow-layout';
import { whenAgentProfilesEnabled } from '@/lib/agentic/agent-profile-flag';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

type Params = { tenantSlug: string; agentId: string };

export const GET = withApiErrorHandling(
    whenAgentProfilesEnabled(
        requirePermission<Params>('admin.agent_registry', async (_req: NextRequest, { params }, ctx) => {
            const { agentId } = await params;
            return jsonResponse({ layout: await getAgentFlowLayout(ctx, agentId) });
        }),
    ),
);

export const PUT = withApiErrorHandling(
    whenAgentProfilesEnabled(
        requirePermission<Params>('admin.agent_registry', async (req: NextRequest, { params }, ctx) => {
            const { agentId } = await params;
            const body = SaveAgentFlowLayoutSchema.parse(await req.json());
            return jsonResponse(await saveAgentFlowLayout(ctx, agentId, body.layout));
        }),
    ),
);
