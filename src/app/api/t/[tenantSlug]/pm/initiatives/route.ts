/**
 * The PM module's initiatives, each with its progress and "late" (GET: `status`,
 * `archived`, `deleted`, `leadUserId`, `health`, `goalId`), and create one
 * (POST).
 * (Islestone module A16; Islestone's `initiatives` route, sub-phase 3.2, same
 * licensor.)
 *
 * Keys: read under `pm_goals.view`, changed under `pm_goals.manage`. The usecase asks the module gate and the keys
 * again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { createInitiative, listInitiatives } from '@/app-layer/usecases/pm/initiative';
import { CreateInitiativeSchema, GoalListQuerySchema } from '@/app-layer/schemas/pm/goal.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_goals.view', async (req: NextRequest, _args, ctx) => {
        const q = GoalListQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listInitiatives(ctx, q));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_goals.manage', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, CreateInitiativeSchema);
        return jsonResponse(await createInitiative(ctx, input), { status: 201 });
    }),
);
