import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { createErpAssetClass, listErpAssetClasses } from '@/app-layer/usecases/erp/assets/classes';
import { ErpAssetClassBody } from '@/app-layer/schemas/erp/assets.schemas';

type Params = { tenantSlug: string; bookId: string };

/** The book's asset classes, retired ones too (P18.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await listErpAssetClasses(ctx, bookId));
    }),
);

/** Add an asset class with its accounts, life and tax category (P18.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const body = ErpAssetClassBody.parse(await req.json());
        const r = await createErpAssetClass(ctx, bookId, body);
        return jsonResponse(r, { status: r.replayed ? 200 : 201 });
    }),
);
