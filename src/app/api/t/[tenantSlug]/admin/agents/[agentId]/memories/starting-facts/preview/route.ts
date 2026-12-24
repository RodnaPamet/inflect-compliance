/**
 * `/api/t/:slug/admin/agents/:agentId/memories/starting-facts/preview`: what
 * would happen to a list of facts for one agent (agent memory, D-MEM-12;
 * `docs/agent-memory-design.md`).
 *
 * POST (`agent_memory.manage`, a person only): each fact accepted, or refused
 * with a reason. Stores nothing. A POST because the facts are the body and must
 * not reach a URL.
 */
import { NextRequest } from 'next/server';

import { PreviewStartingFactsSchema, previewStartingFacts } from '@/app-layer/usecases/agent-memory';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; agentId: string };

export const POST = withApiErrorHandling(
    requirePermission<Params>('agent_memory.manage', async (req: NextRequest, { params }, ctx) => {
        const { agentId } = await params;
        const body = PreviewStartingFactsSchema.parse(await req.json());
        return jsonResponse(await previewStartingFacts(ctx, agentId, body));
    }),
);
