import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { ErpPeriodOpenBody } from '@/app-layer/schemas/erp/books.schemas';

type Params = { tenantSlug: string; bookId: string };

/** Open a book's next period (P14.2); naming an open one replays it. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const body = ErpPeriodOpenBody.parse(await req.json());
        const period = await openErpFiscalPeriod(ctx, bookId, body);
        return jsonResponse(period, { status: period.replayed ? 200 : 201 });
    }),
);
