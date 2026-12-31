/**
 * The Slack channels automation rules may post to: each with whether a post reaches it and the live rules that name it.
 *
 * (Islestone module A38e; Islestone's route of the same purpose, same licensor.)
 * Under `pm_integrations.manage`, the key pointing a rule at one asks. A channel
 * is added from Slack, never here. A 404 while Slack is closed on the deployment.
 */
import type { NextRequest } from 'next/server';

import { listChatChannels } from '@/app-layer/usecases/pm/chat-channel';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenSlackOpen } from '@/lib/pm/chat/http';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(whenSlackOpen(requirePermission<{ tenantSlug: string }>('pm_integrations.manage', async (_req: NextRequest, _args, ctx) => jsonResponse(await listChatChannels(ctx)))));
