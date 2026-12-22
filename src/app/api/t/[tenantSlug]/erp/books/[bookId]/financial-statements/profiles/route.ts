import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpReportingProfiles, proposeErpReportingProfile } from '@/app-layer/usecases/erp/statements/profiles';
import { ErpReportingProfileBody, ErpStatementYearQuery } from '@/app-layer/schemas/erp/statements.schemas';

type Params = { tenantSlug: string; bookId: string };

/** What each year's statements must hold (P18.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const query = ErpStatementYearQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpReportingProfiles(ctx, bookId, query));
    }),
);

/** Propose a year's reporting profile (P18.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const input = ErpReportingProfileBody.parse(await req.json());
        const result = await proposeErpReportingProfile(ctx, bookId, input);
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
