/**
 * PM intake's blocked senders (Islestone module A9c; Islestone's
 * `intake/blocked-senders` route, same licensor): the workspace's and the
 * visible projects' blocks (GET), and blocking an address on a project or the
 * workspace (POST). Key `pm_intake.manage`; the usecase asks the module gate
 * and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { blockSender, listBlockedSenders } from '@/app-layer/usecases/pm/intake-blocked-senders';
import { BlockSenderSchema } from '@/app-layer/schemas/pm/intake.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_intake.manage', async (_req: NextRequest, _args, ctx) => {
        return jsonResponse(await listBlockedSenders(ctx));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_intake.manage', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, BlockSenderSchema);
        const out = await blockSender(ctx, input);
        return jsonResponse(out.row, { status: out.created ? 201 : 200 });
    }),
);
