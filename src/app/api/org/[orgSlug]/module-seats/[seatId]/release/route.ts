/**
 * Release one of the organization's named module seats (Inflect Business
 * P12.1c).
 *
 *   POST /api/org/[orgSlug]/module-seats/[seatId]/release
 *
 * A claimed seat's holder loses the module and keeps GRC and Audit; a
 * reserved seat's invitation keeps no seat. Takes `canManageModules`,
 * refused through `requireOrgPermission` with an `ORG_AUTHZ_DENIED` row;
 * mutation-rate-limited and audited in the usecase. The body is empty.
 */
import { NextResponse } from 'next/server';

import { withApiErrorHandling } from '@/lib/errors/api';
import { requireOrgPermission } from '@/lib/security/org-permission-middleware';
import { releaseModuleSeat } from '@/app-layer/usecases/module-seats';

export const POST = withApiErrorHandling(
    requireOrgPermission<{ orgSlug: string; seatId: string }>('canManageModules', async (_req, args, ctx) => {
        const { seatId } = args.params;
        return NextResponse.json({ result: await releaseModuleSeat(ctx, { seatId }) });
    }),
);
