/**
 * GET  /api/t/{slug}/admin/code-execution — whether this workspace's agents
 *      may run code (`run_code`), who decided, and the owner's stored toggle.
 * PUT  /api/t/{slug}/admin/code-execution — an owner turns it on or off.
 *
 * Agent code execution, Step 4 (`docs/agent-code-execution-design.md`, "Who
 * may use it", keys 1 and 2). The GET is `admin.view`, so every admin sees the
 * switch, as they see the Managed Agents switch beside it. The PUT is
 * `admin.tenant_lifecycle`, OWNER-only, and the usecase also refuses an API
 * key, an agent and a job. `.strict()`, so a mistyped key is a 400 rather than
 * a silent no-op.
 */
import { z } from 'zod';
import type { NextRequest } from 'next/server';

import { getCodeExecutionSwitch, setCodeExecutionSwitch } from '@/app-layer/usecases/code-execution-switch';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

const Body = z.object({ enabled: z.boolean() }).strict();

const getHandler = requirePermission('admin.view', async (_req: NextRequest, _ctx, requestCtx) =>
    jsonResponse({ setting: await getCodeExecutionSwitch(requestCtx) }),
);

const putHandler = requirePermission(
    'admin.tenant_lifecycle',
    async (req: NextRequest, _ctx, requestCtx) => {
        const { enabled } = Body.parse(await req.json());
        return jsonResponse({ setting: await setCodeExecutionSwitch(requestCtx, enabled) });
    },
);

export const GET = withApiErrorHandling(getHandler);
export const PUT = withApiErrorHandling(putHandler);
