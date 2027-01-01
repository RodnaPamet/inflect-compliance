import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpParallelCertificates, takeErpParallelCertificate } from '@/app-layer/usecases/erp/cutover/parallel-certificate';
import { ErpParallelTakeBody } from '@/app-layer/schemas/erp/parallel.schemas';

type Params = { tenantSlug: string; bookId: string };

/** The trial months a book holds a certificate of (P27.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => jsonResponse(await listErpParallelCertificates(ctx, { bookId: (await params).bookId }))),
);

/** Take the certificate a person carried from the rehearsal workspace (P27.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const result = await takeErpParallelCertificate(ctx, bookId, ErpParallelTakeBody.parse(await req.json()));
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
