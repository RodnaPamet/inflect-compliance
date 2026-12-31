import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { readHrEmployers } from '@/app-layer/usecases/erp/hr/employers';

type Params = { tenantSlug: string };

/** The books and НАП authorities an HR person chooses from, by name only (P22). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (_req: NextRequest, _c, ctx) => {
        return jsonResponse(await readHrEmployers(ctx));
    }),
);
