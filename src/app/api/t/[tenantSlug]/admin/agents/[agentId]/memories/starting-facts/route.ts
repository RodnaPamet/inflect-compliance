/**
 * `/api/t/:slug/admin/agents/:agentId/memories/starting-facts`: give one agent
 * the facts a person confirmed (agent memory, D-MEM-12;
 * `docs/agent-memory-design.md`).
 *
 * POST (`agent_memory.manage`, a person only). Every check runs again. 201 when
 * facts were added, 200 when the agent held them all, and 409
 * `STARTING_FACTS_CHANGED` with a new preview when something moved since the
 * one the person read; nothing is written then. The preview is answered here
 * rather than thrown, so its text is on no error path. Audited
 * `AGENT_STARTING_FACTS_ADDED` with ids, counts and digests, never the text.
 */
import { NextRequest } from 'next/server';

import { AddStartingFactsSchema, addStartingFacts } from '@/app-layer/usecases/agent-memory';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; agentId: string };

export const POST = withApiErrorHandling(
    requirePermission<Params>('agent_memory.manage', async (req: NextRequest, { params }, ctx) => {
        const { agentId } = await params;
        const body = AddStartingFactsSchema.parse(await req.json());
        const result = await addStartingFacts(ctx, agentId, body);
        if (result.status === 'CHANGED') {
            return jsonResponse({ reason: 'STARTING_FACTS_CHANGED', preview: result.preview }, { status: 409 });
        }
        return jsonResponse(result, { status: result.added > 0 ? 201 : 200 });
    }),
);
