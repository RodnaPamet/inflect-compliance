/**
 * POST /api/t/[tenantSlug]/client/notifications/[id]/read — a client user
 * marks one of its own notifications read (Infleqt Audit 3e, #6240). The body
 * is empty; the person is the session's own.
 */
import { NextRequest } from 'next/server';
import { getClientCtx } from '@/app-layer/context';
import { markClientNotificationRead } from '@/app-layer/usecases/client-notifications';
import { EmptyBodySchema } from '@/lib/schemas';
import { parseJsonBody } from '@/lib/validation/route';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; id: string };

export const POST = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) => {
    const p = await params;
    const ctx = await getClientCtx(p, req);
    await parseJsonBody(req, EmptyBodySchema);
    return jsonResponse(await markClientNotificationRead(ctx, p.id));
});
