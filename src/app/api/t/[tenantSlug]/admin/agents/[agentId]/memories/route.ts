/**
 * `/api/t/:slug/admin/agents/:agentId/memories` — one agent's memories
 * (agent memory, Step 9; `docs/agent-memory-design.md`).
 *
 * GET (`agent_memory.view`): the live memories, newest first, or with
 * `?history=1` the replaced and expired ones too. Each read writes
 * `AGENT_MEMORIES_READ` naming the agent and the count, never the text.
 *
 * DELETE (`agent_memory.manage`, a person only): every memory of the agent,
 * history included. The page asks for the agent's name to be typed first; the
 * usecase audits `AGENT_MEMORIES_WIPED` with the count.
 *
 * Both keys are stated by their own rules above the register's catch-all in
 * `route-permissions.ts`.
 */
import { NextRequest } from 'next/server';

import { listAgentMemories, wipeAgentMemories } from '@/app-layer/usecases/agent-memory';
import { badRequest } from '@/lib/errors/types';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; agentId: string };

function parseHistory(raw: string | null): boolean {
    if (raw === null || raw === '' || raw === '0') return false;
    if (raw === '1') return true;
    throw badRequest('`history` must be 0 or 1.');
}

export const GET = withApiErrorHandling(
    requirePermission<Params>('agent_memory.view', async (req: NextRequest, { params }, ctx) => {
        const { agentId } = await params;
        const includeHistory = parseHistory(req.nextUrl.searchParams.get('history'));
        return jsonResponse(await listAgentMemories(ctx, agentId, { includeHistory }));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<Params>('agent_memory.manage', async (_req: NextRequest, { params }, ctx) => {
        const { agentId } = await params;
        return jsonResponse(await wipeAgentMemories(ctx, agentId));
    }),
);
