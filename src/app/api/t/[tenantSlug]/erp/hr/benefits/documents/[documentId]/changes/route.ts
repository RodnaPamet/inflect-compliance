import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { recordBenefitChange } from '@/app-layer/usecases/erp/hr/benefits/changes';
import { BenefitChangeBody } from '@/app-layer/schemas/erp/benefits.schemas';

type Params = { tenantSlug: string; documentId: string };

/** A change after НОИ accepted the certificate; the same command replays (P32.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { documentId } = await params;
        const { commandId, ...input } = BenefitChangeBody.parse(await req.json());
        const c = await recordBenefitChange(ctx, documentId, { ...input, commandId: commandId ?? req.headers.get('idempotency-key') ?? '' });
        return payResponse(c, c.replayed ? 200 : 201);
    }),
);
