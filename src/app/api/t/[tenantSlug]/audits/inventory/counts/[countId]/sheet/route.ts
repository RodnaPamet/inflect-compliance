import { NextRequest } from 'next/server';
import { getInventoryCountSheet } from '@/app-layer/usecases/audit-inventory-counting';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; countId: string };

/** What is to be counted and what of it is done. Blind: nothing of the book, and nobody else's numbers (Infleqt Audit 7b). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('audits.view', async (_req: NextRequest, { params }, ctx) => {
        const { countId } = await params;
        return jsonResponse(await getInventoryCountSheet(ctx, countId));
    }),
);
