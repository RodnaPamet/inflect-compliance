/**
 * A module's proposal actions, by name (Inflect Business P11.3c3; U25).
 *
 * An agent in a workspace that holds an Inflect Business module proposes the
 * module's records through the module's own propose tools, and the proposal
 * joins the ONE review queue as kind MODULE, naming its module and action on
 * the row (`AgentProposal.sourceModule`, `moduleAction`). Approving one runs
 * the module's own usecase as the approver, so the key the usecase asks is
 * the key approving takes, and the key the proposing agent's principal must
 * hold.
 *
 * The actions themselves (their schemas, what they read when proposed and
 * what they do when approved) are the modules' own, registered in
 * `src/lib/modules/agent-proposals.ts`. This is their names, copied here so a
 * client component (the review queue's labels, the approve affordance) and
 * the leaf tool catalogue can read them without loading a module's usecases.
 * `tests/unit/module-agent-proposals.test.ts` holds the copy equal to the
 * registry, so the two cannot drift.
 *
 * TYPE IMPORTS ONLY.
 */
import type { PermissionKey } from '@/lib/security/permission-key';

export interface ModuleProposalActionEntry {
    /** The module whose record approval creates (`GrantedModule`). */
    readonly module: 'CRM' | 'ERP' | 'PM';
    /** The module's action, stored as `AgentProposal.moduleAction`. */
    readonly action: string;
    /** The agent tool that proposes it. */
    readonly toolName: string;
    /** The key the module's usecase asks: of the proposer's principal and of the approver. */
    readonly permissionKey: PermissionKey;
    /** Further keys the usecase asks beside it, of both. */
    readonly alsoRequires?: readonly PermissionKey[];
    /** `false`: this release reads and decides such proposals and offers nobody the tool (`ModuleProposalAction.offered`). */
    readonly offered?: false;
    /** The module's skill whose evaluation record opens the tool (`ModuleProposalAction.behindSkill`). */
    readonly behindSkill?: string;
}

export const MODULE_PROPOSAL_ACTION_ENTRIES = [
    { module: 'CRM', action: 'task', toolName: 'crm_propose_task', permissionKey: 'crm.accounts_manage' },
    {
        module: 'ERP',
        action: 'bank_match',
        toolName: 'erp_propose_bank_match',
        permissionKey: 'erp_accounting.accounting_manage',
        alsoRequires: ['erp.bank_view'],
    },
    { module: 'PM', action: 'work_item', toolName: 'pm_propose_work_item', permissionKey: 'pm_work_items.create' },
    { module: 'PM', action: 'work_item_change', toolName: 'pm_propose_work_item_change', permissionKey: 'pm_work_items.edit' },
    { module: 'PM', action: 'assignment', toolName: 'pm_propose_assignment', permissionKey: 'pm_work_items.assign' },
    { module: 'PM', action: 'comment', toolName: 'pm_propose_comment', permissionKey: 'pm_work_items.comment' },
    {
        module: 'PM',
        action: 'plan',
        toolName: 'pm_propose_plan',
        permissionKey: 'pm_work_items.create',
        alsoRequires: ['pm_work_items.edit', 'pm_projects.edit'],
        behindSkill: 'pm-project-planning',
    },
    { module: 'PM', action: 'answer', toolName: 'pm_propose_answer', permissionKey: 'pm_work_items.comment', behindSkill: 'pm-question-answering' },
    { module: 'PM', action: 'schedule_change', toolName: 'pm_propose_schedule_change', permissionKey: 'pm_work_items.edit', behindSkill: 'pm-schedule-change' },
] as const satisfies readonly ModuleProposalActionEntry[];

/** `CRM_task`: the action's label and refusal key suffix. */
export type ModuleProposalActionId = `${(typeof MODULE_PROPOSAL_ACTION_ENTRIES)[number]['module']}_${(typeof MODULE_PROPOSAL_ACTION_ENTRIES)[number]['action']}`;

/** Every key a module proposal asks of its proposer and its approver. */
export function moduleProposalKeys(entry: Pick<ModuleProposalActionEntry, 'permissionKey' | 'alsoRequires'>): PermissionKey[] {
    return [entry.permissionKey, ...(entry.alsoRequires ?? [])];
}

/** The entry a stored row names, or `null` for a row this build does not know. */
export function moduleProposalEntry(
    sourceModule: string | null | undefined,
    moduleAction: string | null | undefined,
): ModuleProposalActionEntry | null {
    if (!sourceModule || !moduleAction) return null;
    return (
        (MODULE_PROPOSAL_ACTION_ENTRIES as readonly ModuleProposalActionEntry[]).find(
            (e) => e.module === sourceModule && e.action === moduleAction,
        ) ?? null
    );
}

/** `CRM_task`, or `null` for a row this build does not know. */
export function moduleProposalActionId(
    sourceModule: string | null | undefined,
    moduleAction: string | null | undefined,
): ModuleProposalActionId | null {
    const entry = moduleProposalEntry(sourceModule, moduleAction);
    return entry ? (`${entry.module}_${entry.action}` as ModuleProposalActionId) : null;
}
