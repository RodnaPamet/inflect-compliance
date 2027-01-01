/**
 * GET /api/t/[tenantSlug]/users/assignable — list ACTIVE tenant
 * members in a minimal shape (id + name + email + image) for
 * assignment pickers (task, risk, evidence, etc.).
 *
 * Distinct from `/admin/members` which is admin-gated and exposes
 * session counts + invite/deactivated rows. Any signed-in tenant
 * member can read this roster — gated by the usecase's
 * `assertCanRead`.
 *
 * `?audience=task-reviewer` narrows the roster to the members a task's
 * reviewer may be — those whose role can edit tasks (#4278).
 * `?audience=evidence-requestee` narrows it to the members an evidence
 * request may be asked of — in an audit firm's client workspace, its Clients
 * alone (Infleqt Audit 3d). Any other
 * `audience` value is a 400, not a silently full roster.
 *
 * `?seatsOf=CRM` or `ERP` leaves the roster whole and marks everybody without
 * a seat in that module (`withoutSeat`), whom its writes refuse (#6939).
 *
 * Cache: edge read-tier rate-limit applies automatically (GAP-17 —
 * every tenant-scoped GET).
 */
import { NextRequest } from 'next/server';
import { getTenantCtx } from '@/app-layer/context';
import { listAssignableUsers } from '@/app-layer/usecases/tenant-admin';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import { z } from 'zod';

const AssignableQuerySchema = z
    .object({
        audience: z.enum(['task-reviewer', 'evidence-requestee']).optional(),
        seatsOf: z.enum(['CRM', 'ERP']).optional(),
    })
    .strip();

export const GET = withApiErrorHandling(
    async (
        req: NextRequest,
        { params: paramsPromise }: { params: Promise<{ tenantSlug: string }> },
    ) => {
        const params = await paramsPromise;
        const ctx = await getTenantCtx(params, req);
        const query = AssignableQuerySchema.parse(
            Object.fromEntries(req.nextUrl.searchParams.entries()),
        );
        const users = await listAssignableUsers(ctx, {
            taskReviewersOnly: query.audience === 'task-reviewer',
            evidenceRequesteesOnly: query.audience === 'evidence-requestee',
            seatsOf: query.seatsOf,
        });
        return jsonResponse(users);
    },
);
