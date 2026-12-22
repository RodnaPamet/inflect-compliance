/**
 * One PM checklist record: GET reads it with its sections, checks, results,
 * sign-offs and what completion still misses; PUT changes its name or its
 * recipient list, naming the version it was based on in `If-Match` (428 without,
 * 409 `VERSION_CONFLICT` when it moved). (Islestone module A33b; Islestone's route of the same path, sub-phase 4.5b, same licensor.)
 *
 * Keys: `pm_checklists.view` / `pm_checklists.record`; the usecase asks the module
 * gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { getChecklistRecord, updateChecklistRecord } from '@/app-layer/usecases/pm/checklist-record';
import { UpdateChecklistRecordSchema } from '@/app-layer/schemas/pm/checklist-record.schemas';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string; recordId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('pm_checklists.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getChecklistRecord(ctx, params.recordId));
    }),
);

export const PUT = withApiErrorHandling(
    requirePermission<Params>('pm_checklists.record', async (req: NextRequest, { params }, ctx) => {
        const expected = expectedVersionFrom(req);
        const input = await parseJsonBody(req, UpdateChecklistRecordSchema);
        return jsonResponse(await updateChecklistRecord(ctx, params.recordId, input, expected));
    }),
);
