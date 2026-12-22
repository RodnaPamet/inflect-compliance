/**
 * Import one kind's entries into the equipment library from a CSV the person
 * typed (Islestone module A34b; Islestone's
 * `src/app/api/t/[tenantSlug]/electrical-equipment/import/route.ts`, sub-phase
 * 4.6b, same licensor; its owner decision 413: no shared catalogue, a
 * manufacturer's list typed by the person). POST (`pm_admin.manage`): `{ kind,
 * csv }`; all or nothing (400 `EQUIPMENT_CSV_INVALID` naming each line and
 * column); a row naming an entry already in the library replaces its values;
 * answers `{ created, updated }`.
 */
import type { NextRequest } from 'next/server';

import { importEquipment } from '@/app-layer/usecases/pm/electrical-equipment';
import { jsonResponse } from '@/lib/api-response';
import { EquipmentImportSchema } from '@/lib/pm/electrical/equipment';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_admin.manage', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, EquipmentImportSchema);
        return jsonResponse(await importEquipment(ctx, input));
    }),
);
