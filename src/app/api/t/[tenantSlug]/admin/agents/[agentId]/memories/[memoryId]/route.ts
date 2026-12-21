/**
 * `/api/t/:slug/admin/agents/:agentId/memories/:memoryId` — delete one memory
 * (agent memory, Step 9; `docs/agent-memory-design.md`).
 *
 * DELETE (`agent_memory.manage`, a person only). The page sends it when the
 * undo window closes. Audited `AGENT_MEMORY_DELETED` by id. Stated by its own
 * rule above the register's catch-all in `route-permissions.ts`.
 */
import { NextRequest } from 'next/server';

import { deleteAgentMemory } from '@/app-layer/usecases/agent-memory';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; agentId: string; memoryId: string };

export const DELETE = withApiErrorHandling(
    requirePermission<Params>('agent_memory.manage', async (_req: NextRequest, { params }, ctx) => {
        const { agentId, memoryId } = await params;
        return jsonResponse(await deleteAgentMemory(ctx, agentId, memoryId));
    }),
);
