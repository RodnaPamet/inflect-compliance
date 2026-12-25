/**
 * Who does what with Slack in the PM module (Islestone module A38b;
 * Islestone's `chat.policies.ts`, sub-phase 5.4a, same licensor; its ADR 0022
 * and owner decisions 703 to 705), on the module's keys:
 *
 *   - the connections, and another member's link: `pm_integrations.manage` (the
 *     module's Owners and Admins), changed by a signed-in person alone;
 *   - one's own link: `pm_work_items.view` (a Guest holds none), as the
 *     signed-in person: a Slack user is a person's own, never an API key's or an
 *     agent's.
 */
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import { assertPm, holdsPmKey, refusePm } from '@/app-layer/usecases/pm/policy';

/** Whether the caller reads the connections: asked of a bell about one, too. */
export const mayReadChatConnections = (ctx: Pick<RequestContext, 'appPermissions'>): boolean => holdsPmKey(ctx, 'pm_integrations', 'manage');
export const mayManageChatConnections = (ctx: RequestContext): boolean => mayReadChatConnections(ctx) && isPersonContext(ctx);

/** The module gate and `pm_integrations.manage`, a refusal audited. */
export const assertCanReadChatConnections = (ctx: RequestContext, connectionId = '-') => assertPm(ctx, ['pm_integrations', 'manage'], 'ChatConnection', connectionId);

/** The same, then a person. */
export async function assertCanManageChatConnections(ctx: RequestContext, connectionId = '-'): Promise<void> {
    await assertCanReadChatConnections(ctx, connectionId);
    if (!isPersonContext(ctx)) await refusePm(ctx, 'ChatConnection', connectionId, 'NOT_A_PERSON', 'Slack is connected by the signed-in person, never by an API key, an agent or an automation.');
}

/** Whether the caller links an account of their own: asked by the page that leads there. */
export const mayLinkChatAccount = (ctx: RequestContext): boolean => holdsPmKey(ctx, 'pm_work_items', 'view') && isPersonContext(ctx);

/** The module gate, `pm_work_items.view`, then a person, each refusal audited. */
export async function assertCanLinkChatAccount(ctx: RequestContext): Promise<void> {
    await assertPm(ctx, ['pm_work_items', 'view'], 'ChatIdentity');
    if (!isPersonContext(ctx)) await refusePm(ctx, 'ChatIdentity', '-', 'NOT_A_PERSON', 'A Slack account is linked by the signed-in person, never by an API key, an agent or an automation.');
}
