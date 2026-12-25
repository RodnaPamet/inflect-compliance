/**
 * The keys a rule's execution holds (Islestone modules A35b and A36b; Islestone's
 * `lib/automation/action-keys.ts`, sub-phases 5.1a and 5.1d, same licensor; its
 * owner decision 617). They are the only keys it holds, and the ones the person
 * who saves the rule must hold too, so a rule never does what its maker could not
 * do by hand. "Call webhook", and a notice posted to Slack channels (A38e), ask
 * their saver for one more. Client-safe.
 */
import type { PmPermissionDomain, PmPermissionSet } from '@/lib/modules/pm/contract/roles';

import type { AutomationActionConfig, AutomationActionTypeName } from './action-config';

/** A key of the module (`PmKey` of the gate, named here so this file stays client-safe). */
export type AutomationKey = { [D in PmPermissionDomain]: readonly [D, keyof PmPermissionSet[D] & string] }[PmPermissionDomain];

/** Each action's own keys. A notice asks none: who it reaches is decided by what each of them may read. */
export const AUTOMATION_ACTION_KEYS: Readonly<Record<AutomationActionTypeName, readonly AutomationKey[]>> = {
    NOTIFY: [],
    SET_FIELD: [['pm_work_items', 'edit']],
    ASSIGN: [['pm_work_items', 'assign']],
    ADD_COMMENT: [['pm_work_items', 'comment']],
    CREATE_WORK_ITEM: [['pm_work_items', 'create'], ['pm_projects', 'view']],
    ADD_REVIEW_STEP: [['pm_work_items', 'edit']],
    // The engine queues the delivery, which needs no key.
    WEBHOOK: [],
};

/** Only somebody who manages webhooks and chat channels points a rule at one. The execution never holds this key: the engine queues what is sent. */
export const INTEGRATIONS_SAVE_KEY: AutomationKey = ['pm_integrations', 'manage'];

/** The reads every execution needs to find and test the item it acts on. */
export const AUTOMATION_READ_KEYS: readonly AutomationKey[] = [['pm_work_items', 'view'], ['pm_projects', 'view']];

/** The key a goal asks of whoever names one (its decisions 211 and 220). */
const GOAL_KEY: AutomationKey = ['pm_goals', 'view'];

/** The keys one rule's action needs: its type's, and `pm_goals.view` to set a goal. */
export function actionKeysFor(action: AutomationActionConfig): AutomationKey[] {
    const keys = [...AUTOMATION_ACTION_KEYS[action.actionType]];
    if (action.actionType === 'SET_FIELD' && action.config.field === 'goal' && action.config.goalId !== null) keys.push(GOAL_KEY);
    return keys;
}

/** Whether the action sends something out of the workspace. */
const sendsOutside = (action: AutomationActionConfig): boolean => action.actionType === 'WEBHOOK' || (action.actionType === 'NOTIFY' && action.config.chatChannelIds.length > 0);

/** The keys the person who saves a rule holds for its action: those it acts with, and the one a webhook or a chat channel asks. */
export const saveKeysFor = (action: AutomationActionConfig): AutomationKey[] => (sendsOutside(action) ? [...actionKeysFor(action), INTEGRATIONS_SAVE_KEY] : actionKeysFor(action));

/** The keys a rule's conditions need beyond the reads: filtering by a goal or an initiative names one. */
export function conditionKeysFor(conditions: Readonly<Record<string, readonly string[]>> | null): AutomationKey[] {
    const names = (key: string) => (conditions?.[key]?.length ?? 0) > 0;
    return names('goalId') || names('initiativeId') ? [GOAL_KEY] : [];
}
