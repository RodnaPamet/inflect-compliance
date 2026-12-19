/**
 * `/api/t/:slug/admin/agent-builder/agents` (Inflect Business P11.3c): build
 * an agent. Registers it with its EU AI Act entry, grants its module tools,
 * writes its first profile version and submits it for a second person's
 * approval, each through the register's own usecase.
 */
import { NextRequest } from 'next/server';

import { buildAgent } from '@/app-layer/usecases/agent-builder';
import { whenAgentProfilesEnabled } from '@/lib/agentic/agent-profile-flag';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

type Params = { tenantSlug: string };

export const POST = withApiErrorHandling(
    whenAgentProfilesEnabled(
        requirePermission<Params>('admin.agent_registry', async (req: NextRequest, _route, ctx) => {
            return jsonResponse(await buildAgent(ctx, await req.json()), { status: 201 });
        }),
    ),
);
