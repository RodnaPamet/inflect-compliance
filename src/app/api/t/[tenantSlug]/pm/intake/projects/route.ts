/**
 * Every visible PM project's intake, notify list and new requests, for the
 * module's intake settings (GET, `pm_intake.manage`; Islestone module A8;
 * Islestone's route of the same path, same licensor).
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { listProjectIntakeSettings } from '@/app-layer/usecases/pm/intake-settings';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_intake.manage', async (_req: NextRequest, _args, ctx) => {
        return jsonResponse(await listProjectIntakeSettings(ctx));
    }),
);
