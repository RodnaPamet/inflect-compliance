/**
 * Settings → Electrical design (Islestone module A34b; Islestone's
 * `src/app/api/t/[tenantSlug]/electrical-design-settings/route.ts`, sub-phase
 * 4.6a, same licensor; its owner decision 411).
 *
 *   - GET (`pm_admin.view`): whether the workspace offers electrical design, and
 *     the setting's version.
 *   - PUT (`pm_admin.manage`): `{ enabled }`; `If-Match` the version read (409
 *     `VERSION_CONFLICT`); audited `ELECTRICAL_DESIGN_SETTINGS_CHANGED`.
 */
import type { NextRequest } from 'next/server';

import { getElectricalDesignSettings, setElectricalDesignSettings } from '@/app-layer/usecases/pm/electrical-design-settings';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { ElectricalDesignSettingsSchema } from '@/app-layer/schemas/pm/electrical.schemas';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_admin.view', async (_req: NextRequest, _args, ctx) => jsonResponse(await getElectricalDesignSettings(ctx))),
);

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_admin.manage', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, ElectricalDesignSettingsSchema);
        return jsonResponse(await setElectricalDesignSettings(ctx, input, expectedVersionFrom(req)));
    }),
);
