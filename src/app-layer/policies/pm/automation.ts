/**
 * Who does what with automation rules (Islestone module A35c, A35d; Islestone's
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

export type AutomationViewer = Pick<RequestContext, 'appPermissions'>;

export const mayReadAutomations = (ctx: AutomationViewer) => holdsPmKey(ctx, 'pm_automations', 'view');
export const mayManageAutomations = (ctx: AutomationViewer) => holdsPmKey(ctx, 'pm_automations', 'manage');

/** The module gate and `pm_automations.view`, a refusal audited. */
export const assertCanReadAutomations = (ctx: RequestContext, ruleId = '-') => assertPm(ctx, ['pm_automations', 'view'], 'PmAutomationRule', ruleId);

/** The module gate and `pm_automations.manage`, a refusal audited, then a person. */
export async function assertCanManageAutomations(ctx: RequestContext, ruleId = '-'): Promise<void> {
    await assertPm(ctx, ['pm_automations', 'manage'], 'PmAutomationRule', ruleId);
    if (!isPersonContext(ctx)) await refusePm(ctx, 'PmAutomationRule', ruleId, 'NOT_A_PERSON', 'Automation rules are changed by the signed-in person, never by an API key, an agent or another rule.');
}
