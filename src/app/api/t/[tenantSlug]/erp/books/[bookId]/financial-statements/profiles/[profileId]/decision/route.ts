import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { decideErpReportingProfile } from '@/app-layer/usecases/erp/statements/profiles';
import { ErpStatementYearDecisionBody } from '@/app-layer/schemas/erp/statements.schemas';

type Params = { tenantSlug: string; bookId: string; profileId: string };

/** Another person approves or rejects a reporting profile (P18.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { bookId, profileId } = await params;
        const input = ErpStatementYearDecisionBody.parse(await req.json());
        return jsonResponse(await decideErpReportingProfile(ctx, bookId, profileId, input));
    }),
);
