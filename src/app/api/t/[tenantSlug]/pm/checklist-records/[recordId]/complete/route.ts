/**
 * Complete a PM checklist record: a person, only when every check has a complete
 * result and every sign-off is given (zero is never complete), naming the record's
 * version in `If-Match`. (Islestone module A33b; Islestone's route of the same path, sub-phase 4.5b, same licensor;
 * its owner decision 474.)
 *
 * Key: `pm_checklists.record`; the usecase asks the module gate and the key again,
 * and refuses an API key and an agent.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { completeChecklistRecord } from '@/app-layer/usecases/pm/checklist-record';

type Params = { tenantSlug: string; recordId: string };

export const POST = withApiErrorHandling(
    requirePermission<Params>('pm_checklists.record', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(await completeChecklistRecord(ctx, params.recordId, expectedVersionFrom(req)));
    }),
);
