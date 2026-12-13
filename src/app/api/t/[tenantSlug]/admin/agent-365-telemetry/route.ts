import { z } from 'zod';
import type { NextRequest } from 'next/server';

import {
    getAgent365TelemetrySetting,
    setAgent365Telemetry,
} from '@/app-layer/usecases/agent-365-telemetry-setting';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

/*
    Microsoft Agent 365, Step 3a (#6338): whether an OWNER has turned on
    sending this workspace's agent runs to Agent 365 observability in the
    customer's own Microsoft tenant. `.strict()`, so a mistyped key is a 400
    rather than a silent no-op. Turning it on needs `acknowledged: true`; the
    usecase also refuses an API key, an agent and a job, and turning it off
    cancels the exports still waiting.
*/
const Body = z.object({ enabled: z.boolean(), acknowledged: z.boolean().optional() }).strict();

const getHandler = requirePermission(
    'admin.tenant_lifecycle',
    async (_req: NextRequest, _ctx, requestCtx) => {
        return jsonResponse({ setting: await getAgent365TelemetrySetting(requestCtx) });
    },
);

const putHandler = requirePermission(
    'admin.tenant_lifecycle',
    async (req: NextRequest, _ctx, requestCtx) => {
        const body = Body.parse(await req.json());
        return jsonResponse(await setAgent365Telemetry(requestCtx, body));
    },
);

export const GET = withApiErrorHandling(getHandler);
export const PUT = withApiErrorHandling(putHandler);
