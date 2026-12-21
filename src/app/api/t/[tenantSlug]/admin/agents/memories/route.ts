/**
 * `/api/t/:slug/admin/agents/memories` — the Memory page's index (agent
 * memory, Step 9; `docs/agent-memory-design.md`).
 *
 * GET: the agents of this workspace that hold memories, with how many and when
 * they last remembered. Counts only, never text, so nothing is audited beyond
 * a refusal. `agent_memory.view` (OWNER, ADMIN, AI_ADMIN; no API-key scope
 * carries it), stated by its own rule above the register's catch-all in
 * `route-permissions.ts`.
 */
import { NextRequest } from 'next/server';

import { listAgentsWithMemories } from '@/app-layer/usecases/agent-memory';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('agent_memory.view', async (_req: NextRequest, _route, ctx) => {
        return jsonResponse(await listAgentsWithMemories(ctx));
    }),
);
