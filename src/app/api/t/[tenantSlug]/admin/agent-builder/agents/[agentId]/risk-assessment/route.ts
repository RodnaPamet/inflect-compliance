/**
 * `/api/t/:slug/admin/agent-builder/agents/:agentId/risk-assessment`
 * (Inflect Business P11.3c): the register's risk questionnaire for a builder
 * agent. Read it, and save one answer at a time.
 */
import { NextRequest } from 'next/server';

import {
    getBuilderAgentRiskAssessment,
    saveBuilderAgentRiskAnswer,
} from '@/app-layer/usecases/agent-builder';
import { whenAgentProfilesEnabled } from '@/lib/agentic/agent-profile-flag';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

type Params = { tenantSlug: string; agentId: string };

export const GET = withApiErrorHandling(
    whenAgentProfilesEnabled(
        requirePermission<Params>('admin.agent_registry', async (_req: NextRequest, { params }, ctx) => {
            const { agentId } = await params;
            return jsonResponse(await getBuilderAgentRiskAssessment(ctx, agentId));
        }),
    ),
);

export const PUT = withApiErrorHandling(
    whenAgentProfilesEnabled(
        requirePermission<Params>('admin.agent_registry', async (req: NextRequest, { params }, ctx) => {
            const { agentId } = await params;
            return jsonResponse(await saveBuilderAgentRiskAnswer(ctx, agentId, await req.json()));
        }),
    ),
);
