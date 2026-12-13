/**
 * GET / PUT /api/t/[tenantSlug]/notifications/task-reminders — the caller's
 * own zone and quiet hours for task reminders (Inflect Business P05.3).
 * Europe/Sofia until they choose another; no quiet hours until they set some.
 * Each person's own: nobody sets them for somebody else, and an API key sets
 * nothing.
 */
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { getTenantCtx } from '@/app-layer/context';
import { getTaskReminderPreferences, setTaskReminderPreferences } from '@/app-layer/usecases/task-reminders';
import { parseJsonBody } from '@/lib/validation/route';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string };

const MinuteOfDay = z.number().int().min(0).max(1439);

const PreferencesSchema = z
    .object({
        timeZone: z.string().min(1).max(64),
        quietHours: z.object({ startMinute: MinuteOfDay, endMinute: MinuteOfDay }).strict().nullable(),
    })
    .strict();

export const GET = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) => {
    const ctx = await getTenantCtx(await params, req);
    return jsonResponse(await getTaskReminderPreferences(ctx));
});

export const PUT = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) => {
    const ctx = await getTenantCtx(await params, req);
    const body = await parseJsonBody(req, PreferencesSchema);
    return jsonResponse(await setTaskReminderPreferences(ctx, body));
});
