import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { closeErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { ErpPeriodCloseBody } from '@/app-layer/schemas/erp/books.schemas';

type Params = { tenantSlug: string; periodId: string };

/** Close a fiscal period for good (P14.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { periodId } = await params;
        const body = ErpPeriodCloseBody.parse(await req.json());
        return jsonResponse(await closeErpFiscalPeriod(ctx, periodId, body));
    }),
);
