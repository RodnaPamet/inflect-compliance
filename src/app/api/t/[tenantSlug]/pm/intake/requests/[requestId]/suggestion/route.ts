/**
 * What an AI model would accept an intake request with (POST; roadmap 7.2b):
 * a suggestion for the "Accept" dialog, from the workspace's own projects, types,
 * labels and priorities. A POST, because it calls a model and is paid for; it
 * writes nothing of the request, and accepting is `…/accept`, as before.
 *
 * The route asks `pm_intake.triage`; the usecase asks the module gate, that key
 * and `pm_work_items.create` again, and the door to the model everything else,
 * its daily number included. The sentences are in the language of the page.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { LOCALE_COOKIE, resolveLocale } from '@/lib/locale-constants';
import { requirePermission } from '@/lib/security/permission-middleware';
import { suggestAcceptance } from '@/app-layer/usecases/pm/intake-suggestion';

/** The model has two minutes, and what is read before and after it a little more. */
export const maxDuration = 150;

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; requestId: string }>('pm_intake.triage', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(await suggestAcceptance(ctx, params.requestId, { language: resolveLocale(req.cookies.get(LOCALE_COOKIE)?.value) }));
    }),
);
