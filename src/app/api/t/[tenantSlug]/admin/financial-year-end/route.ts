import { NextRequest } from 'next/server';

import { requirePermission } from '@/lib/security/permission-middleware';
import { getFinancialYearEnd, setFinancialYearEnd } from '@/app-layer/usecases/financial-year-end';
import { UpdateFinancialYearEndInput } from '@/app-layer/schemas/financial-year-end.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { badRequest } from '@/lib/errors/types';
import { jsonResponse } from '@/lib/api-response';

/**
 * The workspace's financial year end (#6017, ISA 402): the date the vendor
 * report-coverage check measures a SOC 1 report period against.
 *
 * Both verbs take `admin.manage`, the key of the other workspace-wide admin
 * settings; the usecase asserts it again.
 */

export const GET = withApiErrorHandling(
    requirePermission('admin.manage', async (_req: NextRequest, _routeArgs, ctx) =>
        jsonResponse(await getFinancialYearEnd(ctx)),
    ),
);

export const PUT = withApiErrorHandling(
    requirePermission('admin.manage', async (req: NextRequest, _routeArgs, ctx) => {
        const raw = await req.json().catch(() => ({}));
        const parsed = UpdateFinancialYearEndInput.safeParse(raw);
        if (!parsed.success) {
            throw badRequest(parsed.error.issues[0]?.message ?? 'Invalid body');
        }
        return jsonResponse(await setFinancialYearEnd(ctx, parsed.data));
    }),
);
