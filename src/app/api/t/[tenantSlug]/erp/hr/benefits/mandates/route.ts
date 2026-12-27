import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { listNoiMandates, requestNoiMandate } from '@/app-layer/usecases/erp/hr/benefits/mandates';
import { NoiMandateBody, NoiMandateListQuery } from '@/app-layer/schemas/erp/benefits.schemas';

type Params = { tenantSlug: string };

/** Who may file to НОИ for an employer (P24.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, _c, ctx) => {
        const { bookId } = NoiMandateListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return payResponse(await listNoiMandates(ctx, bookId));
    }),
);

/** Ask for a mandate from a signed annex 13; the same command replays (P24.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, _c, ctx) => {
        const { commandId, ...input } = NoiMandateBody.parse(await req.json());
        const m = await requestNoiMandate(ctx, { ...input, commandId: commandId ?? req.headers.get('idempotency-key') ?? '' });
        return payResponse(m, m.replayed ? 200 : 201);
    }),
);
