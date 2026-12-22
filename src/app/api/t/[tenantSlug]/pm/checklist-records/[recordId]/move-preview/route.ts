/**
 * What moving a Started PM checklist record onto a newer version would do: results
 * carried, removed and to answer again, sign-offs carried and withdrawn. Nothing is
 * written. (Islestone module A33b; Islestone's route of the same path, sub-phase 4.5b, same licensor; its
 * owner decision 468.)
 *
 * Key: `pm_checklists.record`; the usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { previewChecklistRecordMove } from '@/app-layer/usecases/pm/checklist-record';
import { MovePreviewQuerySchema } from '@/app-layer/schemas/pm/checklist-record.schemas';

type Params = { tenantSlug: string; recordId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('pm_checklists.record', async (req: NextRequest, { params }, ctx) => {
        const q = MovePreviewQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await previewChecklistRecordMove(ctx, params.recordId, q.to));
    }),
);
