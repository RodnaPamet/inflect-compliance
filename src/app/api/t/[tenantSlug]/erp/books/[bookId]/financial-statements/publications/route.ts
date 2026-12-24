import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpPublicationPackages, prepareErpPublicationPackage } from '@/app-layer/usecases/erp/statements/publication';
import { ErpPublicationPackageBody, ErpStatementYearQuery } from '@/app-layer/schemas/erp/statements.schemas';

type Params = { tenantSlug: string; bookId: string };

/** A book's publication packages (P18.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const query = ErpStatementYearQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpPublicationPackages(ctx, bookId, query));
    }),
);

/** Prepare the list of what is filed with the Registry Agency. Nothing is sent (P18.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const input = ErpPublicationPackageBody.parse(await req.json());
        const result = await prepareErpPublicationPackage(ctx, bookId, input);
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
