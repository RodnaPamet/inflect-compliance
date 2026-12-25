import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpCashForecastQuery } from '@/app-layer/schemas/erp/cash.schemas';
import { readErpCashForecast } from '@/app-layer/usecases/erp/cash-forecast';

type Params = { tenantSlug: string; bookId: string };

/** What the book holds, what payments reserve, and what falls due, day by day (P21). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await readErpCashForecast(ctx, bookId, ErpCashForecastQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);
