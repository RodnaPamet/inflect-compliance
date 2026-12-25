/**
 * What the acts from Slack share (Islestone module A38c; Islestone's
 * `chat-slack.ts`, sub-phase 5.4a, same licensor; its ADR 0022 and owner decision
 * 705): the words the module writes there, the prompt to link an account, when a
 * link was last used, and stopping a connection whose token Slack no longer
 * honours. Who acts is `resolveSlackActor` in `chat-create.ts`.
 */
import { slackTokenGone } from '@/app-layer/integrations/providers/pm-chat/slack';
import { appLink } from '@/app-layer/notifications/app-link';
import { ChatRepository } from '@/app-layer/repositories/pm/ChatRepository';
import type { RequestContext } from '@/app-layer/types';
import { workspaceTranslator, type WorkspaceTranslator } from '@/lib/i18n/workspace-text';
import { logger } from '@/lib/observability/logger';
import { privateAnswerWithLink } from '@/lib/pm/chat/slack/blocks';
import { runInPmContext } from '@/lib/pm/db-context';

import { stopChatConnection } from './chat-connection';

/** The words the module writes into Slack, in the workspace's language: Slack does not say whose language a person reads. */
export const chatWords = (locale: string | null): Promise<WorkspaceTranslator> => workspaceTranslator(locale, 'modules.pm.chat.slack');

/** The workspace of a verified request of Slack's. */
export interface ActorPlace {
    connectionId: string;
    tenantId: string;
    tenantSlug: string;
    t: WorkspaceTranslator;
}

export const linkedAccountsUrl = (tenantSlug: string): string => appLink(`/t/${tenantSlug}/pm/inbox/linked-accounts`);

/** "Link your account", with the page where the person does it: linking never starts in Slack. */
export const linkPrompt = (actor: ActorPlace) => privateAnswerWithLink(actor.t('answers.linkPrompt'), linkedAccountsUrl(actor.tenantSlug), actor.t('answers.linkLabel'));

/** When the link was last used, and the connection last heard from. The act is done: a failure here is only logged. */
export async function markActed(ctx: RequestContext, connectionId: string, identityId: string): Promise<void> {
    try {
        const now = new Date();
        await runInPmContext(ctx, async (db) => {
            await ChatRepository.touchActed(db, ctx, identityId, now);
            await ChatRepository.touchReceived(db, ctx, connectionId, now);
        });
    } catch (err) {
        logger.warn('a slack act could not be marked', { component: 'pm-chat', tenantId: ctx.tenantId, error: err instanceof Error ? err.name : 'unknown' });
    }
}

/** A call with the bot's token failed: where Slack no longer honours it, the connection stops as of the moment the token was read. */
export async function stopWhereTokenGone(err: unknown, at: { tenantId: string; connectionId: string; asOf: Date }): Promise<void> {
    if (slackTokenGone(err)) await stopChatConnection({ ...at, reason: 'TOKEN_REFUSED' });
}
