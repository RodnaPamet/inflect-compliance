/**
 * GET / PUT /api/t/[tenantSlug]/admin/ai-features/assistant — what an owner
 * allows the assistant to do: charts and files, personal instructions, saved
 * chats and how long they are kept, and memory. The settings only; no route here returns what a person wrote.
 */
import { NextRequest } from 'next/server';
import { z } from 'zod';

import { CHAT_KEEP_DAYS } from '@/app-layer/ai/assistant/limits';
import { getAssistantSettings, setAssistantSettings } from '@/app-layer/usecases/assistant-settings';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

const Body = z
    .object({
        attachments: z.boolean().optional(),
        instructions: z.boolean().optional(),
        chats: z.boolean().optional(),
        chatKeepDays: z.union(CHAT_KEEP_DAYS.map((days) => z.literal(days))).optional(),
        memory: z.boolean().optional(),
    })
    .strict()
    .refine((body) => Object.keys(body).length > 0, { message: 'Specify at least one setting to change' });

export const GET = withApiErrorHandling(
    requirePermission('admin.tenant_lifecycle', async (_req: NextRequest, _args, ctx) => jsonResponse(await getAssistantSettings(ctx))),
);

export const PUT = withApiErrorHandling(
    requirePermission('admin.tenant_lifecycle', async (req: NextRequest, _args, ctx) =>
        jsonResponse(await setAssistantSettings(ctx, await parseJsonBody(req, Body))),
    ),
);
