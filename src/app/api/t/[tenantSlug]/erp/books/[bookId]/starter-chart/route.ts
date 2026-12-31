import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { installErpStarterChart } from '@/app-layer/usecases/erp/ledger-accounts';

type Params = { tenantSlug: string; bookId: string };

/** Add the starter chart's accounts a book does not have yet. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (_req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await installErpStarterChart(ctx, bookId));
    }),
);
