/**
 * Cancel a Started PM checklist record: the person who started it or an
 * administrator of the module, with an optional reason, naming the record's version
 * in `If-Match` (an audited 403 otherwise). A record is never deleted. (Islestone
 * module A33b; Islestone's route of the same path, sub-phase 4.5b, same licensor; its owner decision 475.)
 *
 * Key: `pm_checklists.record`; the usecase asks the module gate and the key again,
 * and refuses an API key and an agent.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { cancelChecklistRecord } from '@/app-layer/usecases/pm/checklist-record';
import { CancelChecklistRecordSchema } from '@/app-layer/schemas/pm/checklist-record.schemas';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string; recordId: string };

export const POST = withApiErrorHandling(
    requirePermission<Params>('pm_checklists.record', async (req: NextRequest, { params }, ctx) => {
        const expected = expectedVersionFrom(req);
        const input = await parseJsonBody(req, CancelChecklistRecordSchema);
        return jsonResponse(await cancelChecklistRecord(ctx, params.recordId, input, expected));
    }),
);
