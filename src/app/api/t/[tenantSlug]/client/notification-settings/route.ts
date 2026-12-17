/**
 * GET and POST /api/t/[tenantSlug]/client/notification-settings — a client
 * user's own Monday summary switch (Infleqt Audit 3e part 2, #6240; owner
 * decisions 75 and 76). The summary is the only client email its reader can
 * turn off; the person is the session's own.
 */
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { getClientCtx } from '@/app-layer/context';
import { getClientWeeklySummary, setClientWeeklySummary } from '@/app-layer/usecases/client-weekly-summary';
import { parseJsonBody } from '@/lib/validation/route';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string };

const SettingsSchema = z.object({ weeklySummary: z.boolean() }).strict();

export const GET = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) => {
    const ctx = await getClientCtx(await params, req);
    const view = await getClientWeeklySummary(ctx);
    return jsonResponse({ weeklySummary: view.on });
});

export const POST = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) => {
    const ctx = await getClientCtx(await params, req);
    const body = await parseJsonBody(req, SettingsSchema);
    const view = await setClientWeeklySummary(ctx, body.weeklySummary);
    return jsonResponse({ weeklySummary: view.on });
});
