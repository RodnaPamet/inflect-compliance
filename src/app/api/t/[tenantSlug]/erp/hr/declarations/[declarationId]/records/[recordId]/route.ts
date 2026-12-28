import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { exporterLocale } from '@/lib/pdf/wording';
import { readDeclarationRecord } from '@/app-layer/usecases/erp/hr/declarations/views';

type Params = { tenantSlug: string; declarationId: string; recordId: string };

/** One person's declaration 1 record, field by field; the read goes on record (P24). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, { params }, ctx) => {
        const { declarationId, recordId } = await params;
        return payResponse(await readDeclarationRecord(ctx, declarationId, recordId, exporterLocale(req)));
    }),
);
