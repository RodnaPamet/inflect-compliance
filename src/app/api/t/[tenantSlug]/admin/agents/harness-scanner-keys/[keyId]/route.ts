/**
 * `/api/t/:slug/admin/agents/harness-scanner-keys/:keyId` — revoke a scanner
 * key (#3665). The row stays for the scans it signed; it verifies nothing new.
 *
 * PATCH `{ publicKeyMlDsa }` gives a live key its ML-DSA-65 half, once
 * (post-quantum step 4, #6089): from then on it verifies only reports signed
 * with both halves. Same key as registration, `admin.agent_registry`.
 */
import { NextRequest } from 'next/server';

import { addHarnessScannerKeyMlDsaHalf, AddSignerKeyMlDsaHalfSchema, revokeHarnessScannerKey } from '@/app-layer/usecases/agent-harness-scanner-keys';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; keyId: string };

export const DELETE = withApiErrorHandling(
    requirePermission<Params>(
        'admin.agent_registry',
        async (_req: NextRequest, { params }, ctx) => {
            const { keyId } = await params;
            return jsonResponse(await revokeHarnessScannerKey(ctx, { keyId }));
        },
    ),
);

export const PATCH = withApiErrorHandling(
    requirePermission<Params>(
        'admin.agent_registry',
        async (req: NextRequest, { params }, ctx) => {
            const { keyId } = await params;
            const body = AddSignerKeyMlDsaHalfSchema.parse(await req.json());
            return jsonResponse(await addHarnessScannerKeyMlDsaHalf(ctx, { keyId, ...body }));
        },
    ),
);
