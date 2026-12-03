/**
 * /api/t/:slug/admin/external-auditors/:grantId/revoke (#6044)
 *
 * POST — revoke an External auditor's access. The grant is stamped and stays
 *        revoked; the membership is left as it is (owner decision 2026-12-03),
 *        and a pending invitation is revoked with the grant.
 *
 * Requires admin.members.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/lib/security/permission-middleware';
import { withApiErrorHandling } from '@/lib/errors/api';
import { revokeExternalAuditorGrant } from '@/app-layer/usecases/external-auditors';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; grantId: string }>(
        'admin.members',
        async (_req: NextRequest, { params }, ctx) => {
            await revokeExternalAuditorGrant(ctx, params.grantId);
            return new NextResponse(null, { status: 204 });
        },
    ),
);
