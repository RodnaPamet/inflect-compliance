/**
 * How many executions an hour the workspace's rules may run: read, and set
 * (`If-Match` names the version once somebody has set them).
 *
 * (Islestone module A35d; Islestone's route of the same path, sub-phase 5.1a,
 * same licensor.)
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getAutomationSettings, setAutomationSettings } from '@/app-layer/usecases/pm/automation-rule';
import { AutomationSettingsSchema } from '@/app-layer/schemas/pm/automation.schemas';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('pm_automations.view', async (_req: NextRequest, _args, ctx) => {
        return jsonResponse(await getAutomationSettings(ctx));
    }),
);

export const PUT = withApiErrorHandling(
    requirePermission<Params>('pm_automations.manage', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, AutomationSettingsSchema);
        return jsonResponse(await setAutomationSettings(ctx, input, expectedVersionFrom(req)));
    }),
);
