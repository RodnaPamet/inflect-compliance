/**
 * The PM module's intake requests (GET, `pm_intake.view`; Islestone module
 * A8; Islestone's route of the same path, same licensor): a page of one view
 * (`new`, `snoozed`, `spam`, `decided`), optionally one project's or form's.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { listIntakeRequests } from '@/app-layer/usecases/pm/intake-request';
import { IntakeListQuerySchema } from '@/app-layer/schemas/pm/intake.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_intake.view', async (req: NextRequest, _args, ctx) => {
        const query = IntakeListQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listIntakeRequests(ctx, query));
    }),
);
