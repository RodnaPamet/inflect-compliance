import type { NextRequest } from 'next/server';

import { getTenantCtx } from '@/app-layer/context';
import { attachChangeNoticeStream, reconnectDelayMs } from '@/app-layer/usecases/pm/change-notice-hub';
import { openChangeNoticeStream } from '@/app-layer/usecases/pm/change-notice-stream';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { streamCapRefusal } from '@/lib/pm/live/open-notice-streams';
import { sseResponse } from '@/lib/pm/live/sse-response';
import { currentSessionIdOf } from '@/lib/security/session-tracker';

/**
 * The PM module's change-notice stream (Islestone; module map, F2d): a
 * Server-Sent Events response carrying the content-free notices of the
 * caller's workspace that reach them. The usecase asks the module's gate,
 * `pm.view`, a person and a sign-in session; the caps refuse an eleventh tab,
 * a 501st stream in a workspace and a 2,001st in the process with a 429.
 */

// Node, not Edge, and never cached: a long-lived response in the process
// that holds the subscriber.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Seconds a refused connect is told to wait. */
const CAP_RETRY_AFTER_SECONDS = 30;

export const GET = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<{ tenantSlug: string }> }) => {
    const ctx = await getTenantCtx(await params, req);
    const holder = await openChangeNoticeStream(ctx, ctx.apiKeyId ? null : await currentSessionIdOf(req));
    const refusal = streamCapRefusal(ctx.tenantId, ctx.userId);
    if (refusal) {
        return jsonResponse(
            { error: { code: 'RATE_LIMITED', message: 'Too many open change-notice streams.', details: { reason: 'STREAM_CAP', cap: refusal } } },
            { status: 429, headers: { 'Retry-After': String(CAP_RETRY_AFTER_SECONDS), 'Cache-Control': 'no-store' } },
        );
    }
    return sseResponse({
        signal: req.signal,
        retryMs: reconnectDelayMs(),
        open: (channel) => attachChangeNoticeStream(ctx.tenantId, holder, channel),
    });
});
