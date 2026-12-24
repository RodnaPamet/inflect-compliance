/**
 * The people a seat of one module may go to (Inflect Business P12.3a2).
 *
 *   GET /api/org/[orgSlug]/module-seats/candidates?module=CRM
 *
 * Each ACTIVE member of a live workspace of the organization, in a role that
 * reaches modules, who holds no claimed seat of the module yet: exactly the
 * people `POST /module-seats` would accept. Takes `canManageModules`, refused
 * through `requireOrgPermission` with an `ORG_AUTHZ_DENIED` row. A module not
 * sold by the seat is 409 `MODULE_SEAT_NOT_OFFERED`; an unknown query key is
 * a 400.
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';

import { withApiErrorHandling } from '@/lib/errors/api';
import { requireOrgPermission } from '@/lib/security/org-permission-middleware';
import { listModuleSeatCandidates } from '@/app-layer/usecases/module-seats';
import { GRANTED_MODULES, type GrantedModuleId } from '@/lib/modules/gate';

/** The granted modules, as the query names them. */
const MODULE_VALUES = GRANTED_MODULES as readonly [GrantedModuleId, ...GrantedModuleId[]];

const CandidatesQuery = z.object({ module: z.enum(MODULE_VALUES) }).strict();

export const GET = withApiErrorHandling(
    requireOrgPermission<{ orgSlug: string }>('canManageModules', async (req, _args, ctx) => {
        const query = CandidatesQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return NextResponse.json(await listModuleSeatCandidates(ctx, query));
    }),
);
