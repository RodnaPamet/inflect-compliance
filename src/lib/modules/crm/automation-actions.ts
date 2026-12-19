/**
 * CRM's rule actions, as the automation executor runs them (Inflect Business
 * P11.3a). The platform's module-action seam
 * (`src/app-layer/automation/module-actions.ts`, a seam in
 * `eslint-rules/module-boundaries.js`) imports this map and runs the action a
 * CRM rule's `actionConfigJson.kind` names, after it has asked that the
 * workspace still holds CRM. The dependency points from the platform's
 * executor to the module, never back.
 *
 * Each action loads its usecase on first use and never throws: a failure is
 * `{ ok: false }`, which settles the rule's execution FAILED.
 */
import type { ModuleRuleActions } from '@/app-layer/automation/module-actions';

export const CRM_AUTOMATION_ACTIONS: ModuleRuleActions = {
    /** One follow-up task for one deal idle past the rule's threshold. */
    IDLE_DEAL_FOLLOW_UP: async (rule, event) => {
        const { applyCrmIdleDealFiring } = await import('@/app-layer/usecases/crm/automation-firings');
        return applyCrmIdleDealFiring(rule, event);
    },
};
