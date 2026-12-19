/**
 * A module's rule actions (Inflect Business P11.3a).
 *
 * A module's rule is an `AutomationRule` whose `sourceModule` names the module
 * (the CRM idle-deal rule, for one). It is matched and claimed by the one
 * event dispatcher like every rule, and the executor hands it here instead of
 * to the generic action handlers: its `actionConfigJson` names a `kind`, and
 * the module's declared action of that kind runs it, in the module's own
 * code, under the module's own rules.
 *
 * The module's actions are imported through ONE seam
 * (`eslint-rules/module-boundaries.js`): this file imports each module's
 * `src/lib/modules/<m>/automation-actions`, which declares its actions as a
 * map. The dependency points from the platform's executor to the module,
 * never back; the module imports only the types below.
 *
 * Before the module's action runs, the workspace must still hold the module
 * when the action RUNS (D16): an event queued before a grant was withdrawn
 * settles FAILED, naming the module, and nothing is written.
 */
import { readModuleJobAdmission } from '@/lib/server/module-grants.server';
import type { GrantedModuleId } from '@/lib/modules/gate';
import type { ActionResult } from './action-executor';

/** What a module's action is told about the rule that fired. */
export interface ModuleRuleActionRule {
    id: string;
    name: string;
    actionConfigJson: unknown;
    createdByUserId: string | null;
}

/** What a module's action is told about the event that fired the rule. */
export interface ModuleRuleActionEvent {
    tenantId: string;
    event: string;
    entityType?: string;
    entityId?: string;
    data?: Record<string, unknown>;
    /** The `AutomationExecution` the dispatcher claimed for this firing. */
    executionId?: string;
}

/** One kind of a module's rule action. Never throws: a failure is `{ ok: false }`. */
export type ModuleRuleAction = (rule: ModuleRuleActionRule, event: ModuleRuleActionEvent) => Promise<ActionResult>;

/** A module's declared actions, keyed by the `kind` its rules name. */
export type ModuleRuleActions = Readonly<Record<string, ModuleRuleAction>>;

/** The summary prefix of a module rule whose kind the module does not declare. */
export const MODULE_ACTION_UNKNOWN = 'MODULE_ACTION_UNKNOWN' as const;

/**
 * Each module's declared actions, loaded on first use. A module with no
 * rules of its own declares none.
 */
const MODULE_ACTION_LOADERS: Readonly<Record<GrantedModuleId, (() => Promise<ModuleRuleActions>) | null>> = {
    CRM: async () => (await import('@/lib/modules/crm/automation-actions')).CRM_AUTOMATION_ACTIONS,
    ERP: null,
    PM: null,
};

/** The `kind` a module's rule names in its action configuration, or null. */
export function moduleRuleKindOf(actionConfigJson: unknown): string | null {
    if (!actionConfigJson || typeof actionConfigJson !== 'object') return null;
    const kind = (actionConfigJson as Record<string, unknown>).kind;
    return typeof kind === 'string' && kind.length > 0 ? kind : null;
}

/**
 * Run one module's rule. The module must still be held; the rule's kind must
 * be one the module declares.
 */
export async function runModuleRuleAction(
    owner: GrantedModuleId,
    rule: ModuleRuleActionRule,
    event: ModuleRuleActionEvent,
): Promise<ActionResult> {
    const admission = await readModuleJobAdmission(owner, { tenantId: event.tenantId });
    if (!admission.admitted) {
        return {
            ok: false,
            summary: `MODULE_NOT_HELD: the workspace no longer holds ${owner}; the rule did not act`,
            detail: { module: owner, reason: admission.reason },
        };
    }
    const kind = moduleRuleKindOf(rule.actionConfigJson);
    const loader = MODULE_ACTION_LOADERS[owner];
    const action = kind && loader ? (await loader())[kind] : undefined;
    if (!action) {
        return {
            ok: false,
            summary: `${MODULE_ACTION_UNKNOWN}: ${owner} declares no rule action of this kind`,
            detail: { module: owner, kind },
        };
    }
    return action(rule, event);
}
