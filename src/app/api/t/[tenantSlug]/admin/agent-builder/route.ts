/**
 * `/api/t/:slug/admin/agent-builder` (Inflect Business P11.3c; U25): the
 * lightweight agent builder's page read. What it offers (the agent tools and
 * templates of the modules the workspace holds) and the agents it shows, each
 * with what it needs next.
 *
 * A Platform root of the admin console, beside the full register at
 * `admin/agents` (GRC). Every builder route takes the register's own key,
 * `admin.agent_registry`, and answers 404 while agent profiles are off.
 */
import { NextRequest } from 'next/server';

import { getAgentBuilder } from '@/app-layer/usecases/agent-builder';
import { whenAgentProfilesEnabled } from '@/lib/agentic/agent-profile-flag';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

type Params = { tenantSlug: string };

export const GET = withApiErrorHandling(
    whenAgentProfilesEnabled(
        requirePermission<Params>('admin.agent_registry', async (_req: NextRequest, _route, ctx) => {
            return jsonResponse(await getAgentBuilder(ctx));
        }),
    ),
);
