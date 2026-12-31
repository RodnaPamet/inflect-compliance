/**
 * The work items and open requests that look like an intake request (GET;
 * roadmap 7.2a), at most five, each with the words they share or the line that
 * is near in meaning. Reads only: merging is `…/merge`, as before.
 *
 * The route asks `pm_intake.triage`; the usecase asks the module gate and the
 * key again, and answers 404 for a request the caller cannot see. Limited with
 * the module's searches by meaning, in one budget: where that search is open,
 * each request embeds a text. The request's text is in no log line.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { relatedSearchLimited } from '@/lib/pm/search/http';
import { requirePermission } from '@/lib/security/permission-middleware';
import { findSimilarToRequest } from '@/app-layer/usecases/pm/intake-similar';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; requestId: string }>('pm_intake.triage', async (req: NextRequest, { params }, ctx) => {
        return relatedSearchLimited(req, ctx) ?? jsonResponse(await findSimilarToRequest(ctx, params.requestId));
    }),
);
