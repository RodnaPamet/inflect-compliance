import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { searchHrPeople } from '@/app-layer/usecases/erp/hr/people';
import { HrPeopleQuery } from '@/app-layer/schemas/erp/hr-employments.schemas';

type Params = { tenantSlug: string };

/** People of the HR directory an employment may be opened for. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, _c, ctx) => {
        const { q } = HrPeopleQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse({ items: await searchHrPeople(ctx, q ?? '') });
    }),
);
