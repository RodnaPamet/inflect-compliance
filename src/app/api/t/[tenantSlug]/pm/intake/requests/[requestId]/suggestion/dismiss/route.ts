/**
 * The person did not accept a request from what an AI model suggested (POST;
 * roadmap 7.2b): the answer's row of the AI decision log says so. Nothing of the
 * request changes.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { DismissSuggestionSchema } from '@/app-layer/schemas/pm/intake.schemas';
import { dismissSuggestion } from '@/app-layer/usecases/pm/intake-suggestion';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; requestId: string }>('pm_intake.triage', async (req: NextRequest, { params }, ctx) => {
        const { answerId } = await parseJsonBody(req, DismissSuggestionSchema);
        await dismissSuggestion(ctx, params.requestId, answerId);
        return jsonResponse({ ok: true });
    }),
);
