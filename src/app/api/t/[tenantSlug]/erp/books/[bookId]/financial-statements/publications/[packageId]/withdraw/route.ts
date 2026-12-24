import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { withdrawErpPublicationPackage } from '@/app-layer/usecases/erp/statements/publication';
import { ErpPublicationWithdrawBody } from '@/app-layer/schemas/erp/statements.schemas';

type Params = { tenantSlug: string; bookId: string; packageId: string };

/** Withdraw a package that was not filed (P18.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId, packageId } = await params;
        const input = ErpPublicationWithdrawBody.parse(await req.json());
        return jsonResponse(await withdrawErpPublicationPackage(ctx, bookId, packageId, input));
    }),
);
