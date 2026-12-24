import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { draftErpAccountingPolicy } from '@/app-layer/usecases/erp/books';
import { ErpPolicyDraftBody } from '@/app-layer/schemas/erp/books.schemas';

type Params = { tenantSlug: string; bookId: string };

/** Draft a book's next accounting policy revision (P14.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const body = ErpPolicyDraftBody.parse(await req.json());
        return jsonResponse(await draftErpAccountingPolicy(ctx, bookId, body), { status: 201 });
    }),
);
