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
 * `tests/unit/module-agent-proposals.test.ts` holds both equal to this list.
 */
import { CRM_AGENT_PROPOSALS } from './crm/agent-proposals';
import { ERP_AGENT_PROPOSALS } from './erp/agent-proposals';
import type { GrantedModuleId } from './gate';
import type { ModuleProposalAction } from './agent-proposal-types';

export const MODULE_PROPOSAL_ACTIONS: Readonly<Record<GrantedModuleId, readonly ModuleProposalAction[]>> = {
    CRM: CRM_AGENT_PROPOSALS,
    ERP: ERP_AGENT_PROPOSALS,
    PM: [],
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
