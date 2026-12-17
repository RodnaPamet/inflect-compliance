/**
 * GET /api/t/[tenantSlug]/client/notifications — a client user's own bell
 * (Infleqt Audit 3e, #6240): its recent notifications that lead into the
 * client namespace.
 */
import { NextRequest } from 'next/server';
import { getClientCtx } from '@/app-layer/context';
import { listClientNotifications } from '@/app-layer/usecases/client-notifications';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

export const GET = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<{ tenantSlug: string }> }) => {
    const p = await params;
    const ctx = await getClientCtx(p, req);
    return jsonResponse(await listClientNotifications(ctx));
});
