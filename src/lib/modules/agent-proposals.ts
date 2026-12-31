/**
 * The module proposal action registry (Inflect Business P11.3c3; U25).
 *
 * One list per granted module, each the module's own declaration
 * (`src/lib/modules/<m>/agent-proposals.ts`, imported here through a seam in
 * `eslint-rules/module-boundaries.js`). Its readers are the proposal queue
 * (`src/app-layer/usecases/agent-proposals.ts`), which stores, shows and
 * approves a module's proposals only through these actions, and the propose
 * tools (`src/lib/mcp/tools/propose-tools.ts`), which offer a module's tools
 * only where the workspace holds the module.
 *
 * The names are copied into two leaves a client can read
 * (`MODULE_PROPOSAL_ACTION_ENTRIES` in `src/lib/agentic/module-proposal-catalogue.ts`
 * and `MCP_MODULE_PROPOSE_TOOL_NAMES` in `src/lib/mcp/tool-catalogue.ts`);
 * `tests/unit/module-agent-proposals.test.ts` holds both equal to this list, the
 * tool names to the ones that are offered.
 */
import type { PermissionKey } from '@/lib/security/permission-key';

import { CRM_AGENT_PROPOSALS } from './crm/agent-proposals';
import { ERP_AGENT_PROPOSALS } from './erp/agent-proposals';
import type { GrantedModuleId } from './gate';
import { PM_AGENT_PROPOSALS } from './pm/agent-proposals';
import type { ModuleProposalAction } from './agent-proposal-types';

export const MODULE_PROPOSAL_ACTIONS: Readonly<Record<GrantedModuleId, readonly ModuleProposalAction[]>> = {
    CRM: CRM_AGENT_PROPOSALS,
    ERP: ERP_AGENT_PROPOSALS,
    PM: PM_AGENT_PROPOSALS,
};

/**
 * The key reading a module's proposals takes in the queue, beside what
 * `modulesReadableBy` asks. A proposal names the module's records, so whoever
 * may read none of those reads no proposal of them either. CRM's is asked by
 * `modulesReadableBy` itself. ERP's proposals name open items and amounts of
 * the books, so they are read by whoever may read the books; they store nothing
 * a holder of that key may not read, so the restricted bank key is not asked.
 */
export const MODULE_PROPOSALS_KEY: Readonly<Record<GrantedModuleId, PermissionKey | null>> = {
    CRM: null,
    ERP: 'erp_accounting.view',
    PM: 'pm_work_items.view',
};

export interface RegisteredProposalAction extends ModuleProposalAction {
    readonly module: GrantedModuleId;
}

/** Every action, module by module in a fixed order, each list as declared. */
export function moduleProposalActions(): readonly RegisteredProposalAction[] {
    return (Object.keys(MODULE_PROPOSAL_ACTIONS) as GrantedModuleId[])
        .sort()
        .flatMap((moduleId) => MODULE_PROPOSAL_ACTIONS[moduleId].map((a) => ({ ...a, module: moduleId })));
}

/** Whether this release lets an agent propose it, or only reads what a later one wrote. */
export function isOfferedProposal(action: Pick<ModuleProposalAction, 'offered'>): boolean {
    return action.offered !== false;
}

/** The action a stored row names, or `null` for one this build does not know. */
export function moduleProposalAction(
    sourceModule: string | null | undefined,
    moduleAction: string | null | undefined,
): RegisteredProposalAction | null {
    if (!sourceModule || !moduleAction) return null;
    return moduleProposalActions().find((a) => a.module === sourceModule && a.action === moduleAction) ?? null;
}

/** The action a propose tool queues, or `null` for a tool that is not a module's. */
export function moduleProposalActionOfTool(toolName: string): RegisteredProposalAction | null {
    return moduleProposalActions().find((a) => a.toolName === toolName) ?? null;
}
