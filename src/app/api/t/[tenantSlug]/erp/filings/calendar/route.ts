import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpFilingCalendar } from '@/app-layer/usecases/erp/filing/register';
import { ErpFilingCalendarQuery } from '@/app-layer/schemas/erp/filing-packets.schemas';

type Params = { tenantSlug: string };

/** Every filing a year asks of a book, when it is due and what to do next (P19). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, _route, ctx) => {
        const input = ErpFilingCalendarQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getErpFilingCalendar(ctx, input));
    }),
);
