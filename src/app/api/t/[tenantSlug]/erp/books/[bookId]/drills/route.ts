import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpDrills, recordErpDrill } from '@/app-layer/usecases/erp/cutover/drills';
import { ErpDrillBody, ErpDrillListQuery } from '@/app-layer/schemas/erp/parallel.schemas';

type Params = { tenantSlug: string; bookId: string };

/** The exercises a book recorded, and which of them count (P27.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const query = ErpDrillListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpDrills(ctx, { bookId, ...query }));
    }),
);

/** Record an exercise as it went (P27.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const input = ErpDrillBody.parse(await req.json());
        const result = await recordErpDrill(ctx, { ...input, bookId });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
