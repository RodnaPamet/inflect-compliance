/**
 * Start a module trial, as the organization's owner (Inflect Business
 * P12.2d, the sandbox checkout).
 *
 *   POST /api/org/[orgSlug]/module-plans/trials  { offer, commandId }
 *
 * Takes `canManageModules` (refused through `requireOrgPermission` with an
 * `ORG_AUTHZ_DENIED` row); the usecase then admits an organization OWNER
 * only, and an admin's attempt is refused and audited there. The command id
 * makes a retry safe: sent again, it answers the first trial (`duplicate`).
 * Mutation-rate-limited (withApiErrorHandling default) and audited by the
 * one subscription writer. No payment is taken: paid checkout is off (U07).
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';

import { withApiErrorHandling } from '@/lib/errors/api';
import { requireOrgPermission } from '@/lib/security/org-permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { startModuleTrialAsOwner } from '@/app-layer/usecases/module-subscriptions';
import { MODULE_OFFERS } from '@/lib/billing/module-plans';

// STRICT: an unknown key is a 400. The trial's length and seats are the
// plan's defaults, never the caller's.
const TrialSchema = z
    .object({
        offer: z.enum(MODULE_OFFERS),
        commandId: z
            .string()
            .min(8)
            .max(100)
            .regex(/^[A-Za-z0-9_-]+$/),
    })
    .strict();

export const POST = withApiErrorHandling(
    requireOrgPermission<{ orgSlug: string }>('canManageModules', async (req, _args, ctx) => {
        const body = await parseJsonBody(req, TrialSchema);
        return NextResponse.json({ result: await startModuleTrialAsOwner(ctx, body) });
    }),
);
