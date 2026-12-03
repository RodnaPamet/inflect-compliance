/**
 * /api/t/:slug/admin/external-auditors/:grantId (#6044)
 *
 * PUT — change what an External auditor's grant opens: its areas, its scope
 *       (workspace or chosen cycles) and its expiry. A revoked grant is final.
 *
 * Requires admin.members.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/lib/security/permission-middleware';
import { withApiErrorHandling } from '@/lib/errors/api';
import { ExternalAuditorGrantInputSchema } from '@/app-layer/schemas/external-auditor.schemas';
import { updateExternalAuditorGrant } from '@/app-layer/usecases/external-auditors';

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; grantId: string }>(
        'admin.members',
        async (req: NextRequest, { params }, ctx) => {
            const input = ExternalAuditorGrantInputSchema.parse(await req.json());
            await updateExternalAuditorGrant(ctx, params.grantId, input);
            return new NextResponse(null, { status: 204 });
        },
    ),
);
