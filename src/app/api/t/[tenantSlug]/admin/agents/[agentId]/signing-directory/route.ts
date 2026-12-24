/**
 * `/api/t/:slug/admin/agents/:agentId/signing-directory` — where an agent
 * publishes its signing keys (docs/ai-architecture/mastercard-agent-pay.md 2.4).
 *
 * GET    — the recorded directory and what the last read of it found, or
 *          `directory: null` for "not recorded". Reads no network.
 * PUT    — record or change it: `{ directoryUrl }`, an https site. Inflect reads
 *          it at once, so the answer already says whether it is valid. A
 *          directory that is not valid is still recorded: that is the finding.
 * POST   — check now: read the recorded directory once more.
 * DELETE — clear it. An open finding stays open.
 *
 * GET is an inventory read (#3710): `admin.agent_registry_view`, or the register
 * key whose holders always could. Every write keeps the register key alone, and
 * no API-key scope carries that key. `usecases/agent-signing-directory.ts` is
 * the only writer.
 */
import { NextRequest } from 'next/server';

import {
    checkAgentSigningDirectory,
    clearAgentSigningDirectory,
    getAgentSigningDirectory,
    setAgentSigningDirectory,
} from '@/app-layer/usecases/agent-signing-directory';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; agentId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>(
        { keys: ['admin.agent_registry_view', 'admin.agent_registry'], mode: 'any' },
        async (_req: NextRequest, { params }, ctx) => {
            const { agentId } = await params;
            return jsonResponse(await getAgentSigningDirectory(ctx, agentId));
        },
    ),
);

export const PUT = withApiErrorHandling(
    requirePermission<Params>(
        'admin.agent_registry',
        async (req: NextRequest, { params }, ctx) => {
            const { agentId } = await params;
            return jsonResponse(await setAgentSigningDirectory(ctx, agentId, await req.json()));
        },
    ),
);

export const POST = withApiErrorHandling(
    requirePermission<Params>(
        'admin.agent_registry',
        async (_req: NextRequest, { params }, ctx) => {
            const { agentId } = await params;
            return jsonResponse(await checkAgentSigningDirectory(ctx, agentId));
        },
    ),
);

export const DELETE = withApiErrorHandling(
    requirePermission<Params>(
        'admin.agent_registry',
        async (_req: NextRequest, { params }, ctx) => {
            const { agentId } = await params;
            return jsonResponse(await clearAgentSigningDirectory(ctx, agentId));
        },
    ),
);
