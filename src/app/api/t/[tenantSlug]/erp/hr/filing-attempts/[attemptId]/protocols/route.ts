import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { ProtocolBody } from '@/app-layer/schemas/erp/declarations.schemas';
import { keepProtocol } from '@/app-layer/usecases/erp/hr/declarations/outcomes';

type Params = { tenantSlug: string; attemptId: string };

/** Keep what the authority returned, byte for byte (P24). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, { params }, ctx) => {
        const { attemptId } = await params;
        const kept = await keepProtocol(ctx, attemptId, ProtocolBody.parse(await req.json()));
        return payResponse(kept, kept.replayed ? 200 : 201);
    }),
);
