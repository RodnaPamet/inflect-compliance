/**
 * `/api/t/:slug/admin/agents/:agentId/agent-365` — the agent's Entra agent
 * identity in the customer's own tenant (Microsoft Agent 365, Step 2 of
 * docs/microsoft-agent-365-integration-design.md, #6337).
 *
 * GET    — the stored identity row (no Graph call).
 * POST   — register the agent: create its Entra agent identity through the
 *          workspace's `microsoft-agent-365` blueprint, the owner as sponsor.
 *          201 with the identity. Refusals are 409 with a named `reason`.
 * PATCH  — retry the retirement's disable of a RETIRED agent's identity, when
 *          Graph did not confirm it at retirement (owner decision, 2026-12-12:
 *          retiring disables the identity).
 * DELETE — delete the identity in Entra and mark it removed.
 *
 * ## Why `admin.agent_registry`, at the route
 *
 * Giving an agent an identity in the customer's directory is register
 * authority, the same judgement as registering it (owner decision 1,
 * 2026-12-12: explicit, per agent, by a person). The literal
 * `requirePermission` is the gate because only its denial writes the
 * hash-chained `AUTHZ_DENIED` row; the register's `admin/agents(/.*)?` rule in
 * `ROUTE_PERMISSIONS` records the same key. The usecase refuses an API key and
 * an agent: no API-key scope carries this key, and it asks again.
 */
import { NextRequest } from 'next/server';

import {
    getAgentEntraIdentity,
    registerAgentWithAgent365,
    removeAgentEntraIdentity,
    retryRetirementDisable,
} from '@/app-layer/usecases/agent-entra-identity';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; agentId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('admin.agent_registry', async (_req: NextRequest, { params }, ctx) => {
        const { agentId } = await params;
        return jsonResponse(await getAgentEntraIdentity(ctx, agentId));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<Params>('admin.agent_registry', async (_req: NextRequest, { params }, ctx) => {
        const { agentId } = await params;
        return jsonResponse(await registerAgentWithAgent365(ctx, agentId), { status: 201 });
    }),
);

export const PATCH = withApiErrorHandling(
    requirePermission<Params>('admin.agent_registry', async (_req: NextRequest, { params }, ctx) => {
        const { agentId } = await params;
        return jsonResponse(await retryRetirementDisable(ctx, agentId));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<Params>('admin.agent_registry', async (_req: NextRequest, { params }, ctx) => {
        const { agentId } = await params;
        return jsonResponse(await removeAgentEntraIdentity(ctx, agentId));
    }),
);
