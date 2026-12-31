/**
 * The checklist records run against a PM work item, and the record a failure item
 * was opened from. A reader of the item who does not read checklists learns only
 * how many there are. (Islestone module A33b; Islestone's route of the same path,
 * sub-phase 4.5b, same licensor.)
 *
 * Key: `pm_work_items.view`; the usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { listWorkItemChecklistRecords } from '@/app-layer/usecases/pm/checklist-record';

type Params = { tenantSlug: string; workItemId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('pm_work_items.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await listWorkItemChecklistRecords(ctx, params.workItemId));
    }),
);
