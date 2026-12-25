import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { AttemptHandOffBody } from '@/app-layer/schemas/erp/declarations.schemas';
import { handOffAttempts } from '@/app-layer/usecases/erp/hr/declarations/attempts';

type Params = { tenantSlug: string };

/** A person takes what is ready to the authority's portal, both forms of a month together (P24). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, _args, ctx) => {
        const { commandId, attempts } = AttemptHandOffBody.parse(await req.json());
        return payResponse(await handOffAttempts(ctx, { attempts, commandId: commandId ?? req.headers.get('idempotency-key') ?? '' }));
    }),
);
