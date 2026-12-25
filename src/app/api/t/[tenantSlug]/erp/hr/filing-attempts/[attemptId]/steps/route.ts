import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { AttemptStepBody } from '@/app-layer/schemas/erp/declarations.schemas';
import { recordAttemptStep } from '@/app-layer/usecases/erp/hr/declarations/steps';

type Params = { tenantSlug: string; attemptId: string };

/** Record what became of an attempt, as a person read it (P24). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, { params }, ctx) => {
        const { attemptId } = await params;
        const { commandId, ...step } = AttemptStepBody.parse(await req.json());
        return payResponse(await recordAttemptStep(ctx, attemptId, { ...step, commandId: commandId ?? req.headers.get('idempotency-key') ?? '' }));
    }),
);
