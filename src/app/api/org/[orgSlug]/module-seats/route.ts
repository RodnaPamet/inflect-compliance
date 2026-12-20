/**
 * The organization's named module seats (Inflect Business P12.1c; owner
 * decision 2026-12-19: "a named seat per person per module").
 *
 *   GET  /api/org/[orgSlug]/module-seats → the live seats of each module sold
 *                                          by the seat, and how many the
 *                                          organization's subscriptions buy
 *   POST /api/org/[orgSlug]/module-seats → give one member a seat of one module
 *
 * Both take `canManageModules` (an organization owner or admin), refused
 * through `requireOrgPermission` with an `ORG_AUTHZ_DENIED` row. How many
 * seats there are is the platform operator's, through the subscriptions
 * (`/api/admin/organizations/:slug/module-subscriptions`), never this
 * route's. POST is mutation-rate-limited (withApiErrorHandling default) and
 * audited in the usecase.
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';

import { withApiErrorHandling } from '@/lib/errors/api';
import { requireOrgPermission } from '@/lib/security/org-permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { assignModuleSeat, listOrganizationModuleSeats } from '@/app-layer/usecases/module-seats';
import { GRANTED_MODULES, type GrantedModuleId } from '@/lib/modules/gate';

/** The granted modules, as the body names them. */
const MODULE_VALUES = GRANTED_MODULES as readonly [GrantedModuleId, ...GrantedModuleId[]];

// STRICT: an unknown key is a 400, so a misspelt field is refused rather than
// read as nothing.
const AssignSchema = z
    .object({
        module: z.enum(MODULE_VALUES),
        userId: z.string().min(1).max(200),
    })
    .strict();

export const GET = withApiErrorHandling(
    requireOrgPermission<{ orgSlug: string }>('canManageModules', async (_req, _args, ctx) =>
        NextResponse.json(await listOrganizationModuleSeats(ctx)),
    ),
);

export const POST = withApiErrorHandling(
    requireOrgPermission<{ orgSlug: string }>('canManageModules', async (req, _args, ctx) => {
        const body = await parseJsonBody(req, AssignSchema);
        return NextResponse.json({ result: await assignModuleSeat(ctx, body) });
    }),
);
