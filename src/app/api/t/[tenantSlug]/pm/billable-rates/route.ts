/**
 * Every billable rate of the workspace and its currency (Islestone module A20b;
 * Islestone's route of the same name, same licensor; its owner decisions 272 to
 * 274): `pm_time.rates` only, the settings' and a project's one read. The
 * usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getBillableRates } from '@/app-layer/usecases/pm/billable-rate';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_time.rates', async (_req: NextRequest, _args, ctx) => jsonResponse(await getBillableRates(ctx))),
);
