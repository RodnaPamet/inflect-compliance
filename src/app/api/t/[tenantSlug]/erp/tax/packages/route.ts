import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { generateErpTaxPackage, listErpTaxPackages } from '@/app-layer/usecases/erp/tax-packages';
import { ErpTaxPackageBody, ErpTaxPackageListQuery } from '@/app-layer/schemas/erp/tax.schemas';

/** The VAT and VIES packages of a book (P17.2). */
export const GET = withApiErrorHandling(
    requirePermission('erp_accounting.view', async (req: NextRequest, _route, ctx) => {
        const input = ErpTaxPackageListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpTaxPackages(ctx, input));
    }),
);

/** Generate a period's files as a draft (P17.2). */
export const POST = withApiErrorHandling(
    requirePermission('erp_accounting.accounting_manage', async (req: NextRequest, _route, ctx) => {
        const input = ErpTaxPackageBody.parse(await req.json());
        const result = await generateErpTaxPackage(ctx, input);
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
