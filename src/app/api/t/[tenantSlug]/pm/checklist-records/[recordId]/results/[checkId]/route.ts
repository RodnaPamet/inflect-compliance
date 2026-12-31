/**
 * A check's result in a PM checklist record: the value, a remark, and for a failed
 * check a work item opened here or an open one linked. A change names the result's
 * version in `If-Match`; a check's first result names none. (Islestone module A33b;
 * Islestone's route of the same path, sub-phase 4.5b, same licensor; its owner decisions 470
 * to 472.)
 *
 * Key: `pm_checklists.record`; the usecase asks the module gate and the key again,
 * `pm_work_items.create` to open an item, and refuses an API key and an agent.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { recordCheckResult } from '@/app-layer/usecases/pm/checklist-record';
import { RecordCheckResultSchema } from '@/app-layer/schemas/pm/checklist-record.schemas';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string; recordId: string; checkId: string };

export const PUT = withApiErrorHandling(
    requirePermission<Params>('pm_checklists.record', async (req: NextRequest, { params }, ctx) => {
        const expected = expectedVersionFrom(req);
        const input = await parseJsonBody(req, RecordCheckResultSchema);
        return jsonResponse(await recordCheckResult(ctx, params.recordId, params.checkId, input, expected));
    }),
);
