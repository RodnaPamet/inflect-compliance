/**
 * Find one address's blocks in PM intake (POST, `pm_intake.manage`; Islestone
 * module A9c; Islestone's route of the same path, same licensor): the address
 * arrives in the body, never in a URL, and is hashed before the lookup.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { listBlockedSenders } from '@/app-layer/usecases/pm/intake-blocked-senders';
import { FindBlockedSenderSchema } from '@/app-layer/schemas/pm/intake.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_intake.manage', async (req: NextRequest, _args, ctx) => {
        const { email } = await parseJsonBody(req, FindBlockedSenderSchema);
        return jsonResponse(await listBlockedSenders(ctx, { email }));
    }),
);
