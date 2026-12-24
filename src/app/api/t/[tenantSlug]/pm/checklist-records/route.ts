/**
 * The PM module's checklist records. GET lists the records of the projects the
 * caller sees, newest first; POST starts one on the checklist's current version.
 * (Islestone module A33b; Islestone's route of the same path, sub-phase 4.5b, same licensor;
 * its owner decisions 467 and 469.)
 *
 * Keys: `pm_checklists.view` / `pm_checklists.record`; the usecase asks the module
 * gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { listChecklistRecords, startChecklistRecord } from '@/app-layer/usecases/pm/checklist-record';
import { ListChecklistRecordsQuerySchema, StartChecklistRecordSchema } from '@/app-layer/schemas/pm/checklist-record.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_checklists.view', async (req: NextRequest, _args, ctx) => {
        const q = ListChecklistRecordsQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listChecklistRecords(ctx, q));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_checklists.record', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, StartChecklistRecordSchema);
        return jsonResponse(await startChecklistRecord(ctx, input), { status: 201 });
    }),
);
