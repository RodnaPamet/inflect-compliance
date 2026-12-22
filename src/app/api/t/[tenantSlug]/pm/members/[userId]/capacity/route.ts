/**
 * A member's capacity (Islestone module A21a; Islestone's route of the same
 * path, sub-phase 3.5a, same licensor; its owner decisions 284 and 285): their
 * hours a week from a Monday until the next change. GET, their history, asks
 * `pm_workload.view`; PUT, set it from a Monday (`If-Match` names that Monday's
 * row when there is one), `pm_workload.manage` as a person. Audited
 * `MEMBER_CAPACITY_SET`.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getMemberCapacity, setMemberCapacity } from '@/app-layer/usecases/pm/workload-capacity';
import { SetMemberCapacitySchema } from '@/app-layer/schemas/pm/workload.schemas';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string; userId: string };

export const GET = withApiErrorHandling(requirePermission<Params>('pm_workload.view', async (_req: NextRequest, { params }, ctx) => jsonResponse(await getMemberCapacity(ctx, params.userId))));

export const PUT = withApiErrorHandling(
    requirePermission<Params>('pm_workload.manage', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, SetMemberCapacitySchema);
        return jsonResponse(await setMemberCapacity(ctx, params.userId, input, expectedVersionFrom(req)));
    }),
);
