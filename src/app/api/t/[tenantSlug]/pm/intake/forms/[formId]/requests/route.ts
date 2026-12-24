/**
 * Send a request through a PM intake form (POST, `pm_projects.view`;
 * Islestone module A8; Islestone's route of the same path, same licensor).
 * The body is validated by the form's own compiled schema in the usecase; a
 * form that is not open now is a 404.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { sendIntakeRequest } from '@/app-layer/usecases/pm/intake-request';
import { badRequest } from '@/lib/errors/types';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; formId: string }>('pm_projects.view', async (req: NextRequest, { params }, ctx) => {
        const body: unknown = await req.json().catch(() => {
            throw badRequest('The request body must be JSON.');
        });
        return jsonResponse(await sendIntakeRequest(ctx, params.formId, body), { status: 201 });
    }),
);
