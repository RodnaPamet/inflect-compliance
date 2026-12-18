/**
 * The organization's module grants and per-workspace switches (Inflect
 * Business P02.1, U26).
 *
 *   GET /api/org/[orgSlug]/modules → the modules granted to the organization,
 *                                    and each live workspace's switches (read)
 *   PUT /api/org/[orgSlug]/modules → switch one module off, or back on, for
 *                                    one workspace (canManageModules)
 *
 * Granting a module to the organization is the platform operator's
 * (`/api/admin/organizations/:slug/modules`), never this route's. PUT is
 * mutation-rate-limited (withApiErrorHandling default), refuses through
 * `requireOrgPermission` with an `ORG_AUTHZ_DENIED` row, and audits a change in
 * the usecase.
 */
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { getOrgCtx } from '@/app-layer/context';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requireOrgPermission } from '@/lib/security/org-permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { getOrgModuleSettings, setWorkspaceModuleOptOut } from '@/app-layer/usecases/org-module-grants';
import { GRANTED_MODULES, type GrantedModuleId } from '@/lib/modules/gate';

/** The granted modules, as the body names them. */
const MODULE_VALUES = GRANTED_MODULES as readonly [GrantedModuleId, ...GrantedModuleId[]];

interface RouteContext {
    params: Promise<{ orgSlug: string }>;
}

// STRICT: an unknown key is a 400, so a misspelt field is refused rather than
// read as nothing.
const SwitchSchema = z
    .object({
        tenantSlug: z.string().min(1).max(200),
        module: z.enum(MODULE_VALUES),
        optedOut: z.boolean(),
    })
    .strict();

export const GET = withApiErrorHandling(async (req: NextRequest, routeCtx: RouteContext) => {
    const ctx = await getOrgCtx(await routeCtx.params, req);
    return NextResponse.json({ modules: await getOrgModuleSettings(ctx) });
});

export const PUT = withApiErrorHandling(
    requireOrgPermission<{ orgSlug: string }>('canManageModules', async (req, _args, ctx) => {
        const body = await parseJsonBody(req, SwitchSchema);
        return NextResponse.json({ result: await setWorkspaceModuleOptOut(ctx, body) });
    }),
);
