import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { withdrawBenefitChange } from '@/app-layer/usecases/erp/hr/benefits/changes';
import { BenefitChangeWithdrawalBody } from '@/app-layer/schemas/erp/benefits.schemas';

type Params = { tenantSlug: string; documentId: string; changeId: string };

/** A change recorded in error, while НОИ holds nothing of it (P32.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { documentId, changeId } = await params;
        return payResponse(await withdrawBenefitChange(ctx, documentId, changeId, BenefitChangeWithdrawalBody.parse(await req.json())));
    }),
);
