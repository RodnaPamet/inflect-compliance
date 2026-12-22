/**
 * Who does what with webhooks (Islestone module A37c; Islestone's
 * `webhook.policies.ts`, same licensor; its owner decision 653). They are the
 * workspace's, read and changed under `pm_integrations.manage` (the module's
 * Owners and Admins), and every change is a signed-in person's act: an API key,
 * an automation or an agent never configures where data leaves to.
 */
import type { RequestContext } from '@/app-layer/types';
import { isPersonContext } from '@/app-layer/request-context-kind';
import { assertPm, holdsPmKey, refusePm } from '@/app-layer/usecases/pm/policy';

/** Whether the caller reads and changes webhooks: asked of a bell about one (A37d). */
export const mayManageWebhooks = (ctx: RequestContext): boolean => holdsPmKey(ctx, 'pm_integrations', 'manage');

/** The module gate and `pm_integrations.manage`, a refusal audited. */
export const assertCanReadWebhooks = (ctx: RequestContext, webhookId = '-') => assertPm(ctx, ['pm_integrations', 'manage'], 'Webhook', webhookId);

/** The same, then a person. */
export async function assertCanManageWebhooks(ctx: RequestContext, webhookId = '-'): Promise<void> {
    await assertCanReadWebhooks(ctx, webhookId);
    if (!isPersonContext(ctx)) await refusePm(ctx, 'Webhook', webhookId, 'NOT_A_PERSON', 'Webhooks are changed by the signed-in person, never by an API key, an agent or an automation.');
}
