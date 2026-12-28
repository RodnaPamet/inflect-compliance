/**
 * The keys a rule's execution holds (Islestone modules A35b and A36b; Islestone's
 * `lib/automation/action-keys.ts`, sub-phases 5.1a and 5.1d, same licensor; its
 * owner decision 617). They are the only keys it holds, and the ones the person
 * who saves the rule must hold too, so a rule never does what its maker could not
 * do by hand. "Call webhook", a notice posted to Slack channels (A38e) and "Hand
 * to an agent" (6.3d) ask their saver for one more, which the execution never
 * holds. Client-safe.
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
    // The agent works with a person's rights, so that person is asked for the key each time (`DELEGATE_SAVE_KEY`), never the execution.
    HAND_TO_AGENT: [],
};

/** Only somebody who manages webhooks and chat channels points a rule at one. The execution never holds this key: the engine queues what is sent. */
export const INTEGRATIONS_SAVE_KEY: AutomationKey = ['pm_integrations', 'manage'];

/**
 * Only somebody who may hand work to agents makes a rule that does. The execution
 * never holds this key: whoever the rule asks as is asked for it when it runs, so
 * a rule hands nothing over for a person who no longer could.
 */
export const DELEGATE_SAVE_KEY: AutomationKey = ['pm_work_items', 'delegate'];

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

/** The keys the person who saves a rule holds for its action: those it acts with, and the one a webhook, a chat channel or an agent asks. */
export function saveKeysFor(action: AutomationActionConfig): AutomationKey[] {
    const keys = actionKeysFor(action);
    if (sendsOutside(action)) keys.push(INTEGRATIONS_SAVE_KEY);
    if (action.actionType === 'HAND_TO_AGENT') keys.push(DELEGATE_SAVE_KEY);
    return keys;
}

/** The keys a rule's conditions need beyond the reads: filtering by a goal or an initiative names one. */
export function conditionKeysFor(conditions: Readonly<Record<string, readonly string[]>> | null): AutomationKey[] {
    const names = (key: string) => (conditions?.[key]?.length ?? 0) > 0;
    return names('goalId') || names('initiativeId') ? [GOAL_KEY] : [];
}
