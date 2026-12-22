import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpStatementSigners, recordErpStatementSignature } from '@/app-layer/usecases/erp/statements/signatures';
import { ErpStatementSignatureBody } from '@/app-layer/schemas/erp/statements.schemas';

type Params = { tenantSlug: string; bookId: string; setId: string };

/** The signatures the year needs, recorded or missing (P18.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { bookId, setId } = await params;
        return jsonResponse(await getErpStatementSigners(ctx, bookId, setId));
    }),
);

/** Record that a signed copy of these exact figures exists (P18.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId, setId } = await params;
        const input = ErpStatementSignatureBody.parse(await req.json());
        const result = await recordErpStatementSignature(ctx, bookId, setId, input);
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
