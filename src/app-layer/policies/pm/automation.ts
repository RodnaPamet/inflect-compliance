/**
 * Who does what with automation rules (Islestone modules A35c, A35d, A35e and A38e; Islestone's
 * `automation.policies.ts`, sub-phases 5.1a and 5.1b, same licensor; its owner
 * decision 616), on the module's keys (the module map, section 5):
 * `pm_automations.view` reads the rules and the runs they made (the module's
 * Owners, Admins and Members); `pm_automations.manage` makes, changes, turns on
 * and off and archives them, runs one by hand, cancels a run and sets the
 * hourly limits (Owners and Admins).
 *
 * A rule is a person's act: an API key, an agent, a job or another rule never
 * writes one. What a rule may do is asked of the person who saves it, key by
 * key (`usecases/pm/automation-rule.ts`), so it never lends them its own.
 */
import type { RequestContext } from '@/app-layer/types';
import { isPersonContext } from '@/app-layer/request-context-kind';
import { assertPm, holdsPmKey, refusePm } from '@/app-layer/usecases/pm/policy';
import { isPmSlackAvailable } from '@/lib/pm/chat/switch';
import { AUTOMATION_ACTION_KEYS, AUTOMATION_READ_KEYS, conditionKeysFor, DELEGATE_SAVE_KEY, INTEGRATIONS_SAVE_KEY, type AutomationKey } from '@/lib/pm/automation/action-keys';
import type { AutomationPageAffordances } from '@/lib/pm/automation/types';

import { mayReadChatConnections } from './chat';

export type AutomationViewer = Pick<RequestContext, 'appPermissions'>;

export const mayReadAutomations = (ctx: AutomationViewer) => holdsPmKey(ctx, 'pm_automations', 'view');
export const mayManageAutomations = (ctx: AutomationViewer) => holdsPmKey(ctx, 'pm_automations', 'manage');

/** Every key a rule may need of whoever saves it: its reads, each action's own, a webhook's, an agent's and a goal's. */
const RULE_KEYS: readonly AutomationKey[] = [...AUTOMATION_READ_KEYS, ...Object.values(AUTOMATION_ACTION_KEYS).flat(), INTEGRATIONS_SAVE_KEY, DELEGATE_SAVE_KEY, ...conditionKeysFor({ goalId: ['any'] })];

/** What the Automations pages offer the viewer: the predicates the usecases assert, so a page never offers what a save would refuse. */
export function automationPageAffordances(ctx: AutomationViewer): AutomationPageAffordances {
    const held = RULE_KEYS.filter((key) => holdsPmKey(ctx, ...key)).map(([domain, action]) => `${domain}.${action}`);
    return { manage: mayManageAutomations(ctx), heldKeys: [...new Set(held)], chatChannels: isPmSlackAvailable() && mayReadChatConnections(ctx) };
}

/** The module gate and `pm_automations.view`, a refusal audited. */
export const assertCanReadAutomations = (ctx: RequestContext, ruleId = '-') => assertPm(ctx, ['pm_automations', 'view'], 'PmAutomationRule', ruleId);

/** The module gate and `pm_automations.manage`, a refusal audited, then a person. */
export async function assertCanManageAutomations(ctx: RequestContext, ruleId = '-'): Promise<void> {
    await assertPm(ctx, ['pm_automations', 'manage'], 'PmAutomationRule', ruleId);
    if (!isPersonContext(ctx)) await refusePm(ctx, 'PmAutomationRule', ruleId, 'NOT_A_PERSON', 'Automation rules are changed by the signed-in person, never by an API key, an agent or another rule.');
}
