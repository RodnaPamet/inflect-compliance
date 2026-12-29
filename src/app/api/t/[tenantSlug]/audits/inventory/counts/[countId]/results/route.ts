import { NextRequest } from 'next/server';
import { getInventoryCountResults } from '@/app-layer/usecases/audit-inventory-count-results';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; countId: string };

/** What a test count found beside what the book says, and what was decided and concluded (Infleqt Audit 7b-2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('audits.view', async (_req: NextRequest, { params }, ctx) => {
        const { countId } = await params;
        return jsonResponse(await getInventoryCountResults(ctx, countId));
    }),
);
