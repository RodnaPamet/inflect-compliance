import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { readBenefitPaperLog } from '@/app-layer/usecases/erp/hr/benefits/changes';
import { BenefitPaperLogQuery } from '@/app-layer/schemas/erp/benefits.schemas';

type Params = { tenantSlug: string };

/** The papers one employer was handed in a year, in the order they came; every read goes on record (P32.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, _c, ctx) =>
        payResponse(await readBenefitPaperLog(ctx, BenefitPaperLogQuery.parse(Object.fromEntries(req.nextUrl.searchParams))))),
);
