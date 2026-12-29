import { NextRequest } from 'next/server';
import { detachInventoryEvidence } from '@/app-layer/usecases/audit-inventory-count-evidence';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; countId: string; attachmentId: string };

/** Take evidence off a test count (Infleqt Audit 7b-2). The evidence itself stays. */
export const DELETE = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (_req: NextRequest, { params }, ctx) => {
        const { countId, attachmentId } = await params;
        return jsonResponse(await detachInventoryEvidence(ctx, countId, attachmentId));
    }),
);
