/**
 * What Slack tells the PM module (Islestone module A38b; Islestone's
 * `receiveSlackEvent`, sub-phase 5.4a, same licensor): a verified event is
 * placed in the workspace that connected its Slack team, queued and answered at
 * once, since Slack waits three seconds.
 *
 * The workspace is found by the Slack team under a named bypass, ids alone, and
 * must hold the module now. A team nobody connected, one being disconnected and
 * a repeat are answered as an accepted event is, so a caller learns nothing
 * about who uses the product. A posted link (A38c) queues its preview, when it
 * is a work item of that workspace.
 */
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { enqueue } from '@/app-layer/jobs/queue';
import { ChatRepository } from '@/app-layer/repositories/pm/ChatRepository';
import { runWithoutRls } from '@/lib/db/rls-middleware';
import { logger } from '@/lib/observability/logger';
import { rememberSlackEvent, wasSlackEventSeen } from '@/lib/pm/chat/seen-events';
import type { SlackEventDelivery } from '@/lib/pm/chat/slack/events';
import { runInPmContext } from '@/lib/pm/db-context';
import { readHeldModules } from '@/lib/server/module-grants.server';

import { stopChatConnection } from './chat-connection';
import { linksToPreview } from './chat-preview';

export type SlackEvent = Exclude<SlackEventDelivery, { kind: 'url_verification' } | { kind: 'ignored' }>;
export type SlackStopEvent = Exclude<SlackEvent, { kind: 'link_shared' }>;
export type SlackEventOutcome = 'queued' | 'duplicate' | 'unknown_workspace' | 'nothing';

/** The CONNECTED connection of a Slack team, in a workspace that holds PM now, or null. */
async function connectionOfTeam(teamId: string): Promise<{ connectionId: string; tenantId: string; tenantSlug: string } | null> {
    const row = await runWithoutRls({ reason: 'webhook-ingest' }, (db) => ChatRepository.bySlackTeam(db, teamId));
    if (!row || row.state !== 'CONNECTED' || row.tenant.deletedAt) return null;
    if (!(await readHeldModules(row.tenant)).includes('PM')) return null;
    return { connectionId: row.id, tenantId: row.tenantId, tenantSlug: row.tenant.slug };
}

/** One job per Slack event: the id's shape is checked before it gets here, and holds no colon. */
const chatEventJobId = (eventId: string): string => `pm-chat-event-${eventId}`;
const chatPreviewJobId = (eventId: string): string => `pm-chat-preview-${eventId}`;

/** Take one verified event. A queue that fails throws: Slack repeats the event. */
export async function receiveSlackEvent(event: SlackEvent): Promise<SlackEventOutcome> {
    const connection = await connectionOfTeam(event.teamId);
    if (!connection) return 'unknown_workspace';
    const { connectionId, tenantId, tenantSlug } = connection;
    const links = event.kind === 'link_shared' ? linksToPreview(event.shared, tenantSlug) : [];
    if (event.kind === 'link_shared' && links.length === 0) return 'nothing';
    if (await wasSlackEventSeen(event.eventId)) return 'duplicate';
    const ctx = await buildTenantSystemJobContext({ tenantId, tenantSlug, job: 'pm-chat-receiver' });
    await runInPmContext(ctx, (db) => ChatRepository.touchReceived(db, ctx, connectionId, new Date()));
    if (event.kind === 'link_shared') {
        const { slackUserId, channel, target } = event.shared;
        await enqueue('pm-chat-preview', { tenantId, tenantSlug, connectionId, slackUserId, channel, target, links }, { jobId: chatPreviewJobId(event.eventId) });
    } else {
        await enqueue('pm-chat-event', { tenantId, connectionId, kind: event.kind, at: event.at.toISOString() }, { jobId: chatEventJobId(event.eventId) });
    }
    await rememberSlackEvent(event.eventId);
    logger.info('slack event queued', { component: 'pm-chat', tenantId, connectionId, kind: event.kind });
    return 'queued';
}

/** The `pm-chat-event` job: the connection Slack stopped. */
export async function processSlackEvent(input: { tenantId: string; connectionId: string; kind: SlackStopEvent['kind']; at: string }): Promise<'stopped' | 'unchanged'> {
    return stopChatConnection({
        tenantId: input.tenantId,
        connectionId: input.connectionId,
        reason: input.kind === 'app_uninstalled' ? 'UNINSTALLED_AT_PROVIDER' : 'TOKEN_REFUSED',
        asOf: new Date(input.at),
    });
}
