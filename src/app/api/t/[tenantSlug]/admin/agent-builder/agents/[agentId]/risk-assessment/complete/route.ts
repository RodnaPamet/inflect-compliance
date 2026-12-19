/**
 * `/api/t/:slug/admin/agent-builder/agents/:agentId/risk-assessment/complete`
 * (Inflect Business P11.3c): complete the register's risk questionnaire for a
 * builder agent, which scores it.
 */
import { NextRequest } from 'next/server';

import { completeBuilderAgentRiskAssessment } from '@/app-layer/usecases/agent-builder';
import { whenAgentProfilesEnabled } from '@/lib/agentic/agent-profile-flag';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

type Params = { tenantSlug: string; agentId: string };

export const POST = withApiErrorHandling(
    whenAgentProfilesEnabled(
        requirePermission<Params>('admin.agent_registry', async (_req: NextRequest, { params }, ctx) => {
            const { agentId } = await params;
            return jsonResponse(await completeBuilderAgentRiskAssessment(ctx, agentId));
        }),
    ),
);
