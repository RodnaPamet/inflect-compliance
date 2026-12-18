import { NextRequest } from 'next/server';

import { getFrameworkEvidenceGaps } from '@/app-layer/usecases/framework';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import { requirePermission } from '@/lib/security/permission-middleware';

/**
 * GET /api/t/:tenantSlug/frameworks/:frameworkKey/evidence-gaps
 *
 * The evidence-gap panel's read (F2, owner decisions 2026-12-18): which
 * controls holding current evidence now hold none thirty days from now, and
 * which of this framework's requirements they reach. Read-only, advisory, and
 * never a coverage figure — `getFrameworkEvidenceGaps`
 * (`usecases/framework/evidence-gaps.ts`) carries the rules.
 *
 * `admin.view`: the panel is shown to admins only. A literal
 * `requirePermission`, so a refusal writes an `AUTHZ_DENIED` row; the page
 * asks for this only when the viewer holds the key, so an ordinary member's
 * visit to the Coverage tab writes nothing. With the workspace's switch off the
 * answer is `{ enabled: false }` and nothing is computed.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; frameworkKey: string }>(
        'admin.view',
        async (_req: NextRequest, { params }, ctx) =>
            jsonResponse(await getFrameworkEvidenceGaps(ctx, params.frameworkKey)),
    ),
);
