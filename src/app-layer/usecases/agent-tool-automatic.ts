/**
 * The Owner's switch: an agent may use one of its proposing tools without an
 * approval (Islestone module 6.3e; Islestone's ADR 0003, section 9).
 *
 * It stands on the GRANT, one agent and one tool, and goes when the grant goes: a
 * tool that is taken back and granted again starts with a person deciding. Only a
 * tool whose module lets an agent write by itself has it at all
 * (`ModuleProposalAction.automatic`), and the module still says for whom and on
 * what (`usecases/pm/delegate-automatic.ts`).
 *
 * TWO KEYS, BECAUSE THE TWO DIRECTIONS ARE NOT THE SAME ACT:
 *
 *   - ON is the workspace Owner's, a person acting for themselves. Not that of
 *     everybody who may grant a tool, and not that of a custom role an Owner once
 *     gave the owner's key: the same three questions as a member's line of defence
 *     asks (`membership-line-of-defence.ts`).
 *   - OFF is anybody's who may give the agent its tools or take them away. It
 *     only narrows, so it asks nothing of the agent and works on a retired one.
 *
 * IT LOOSENS NOTHING. The approval ladder decides how many people must sign, from
 * the agent's policy card, its risk tier and its autonomy level, and a proposal is
 * made at once only where it already says that nobody must. The switch cannot be
 * turned on over it, and the refusal names every rule that stands in the way. The
 * rules may still be made stricter afterwards: then the switch stays on and does
 * nothing, the page says so, and a person decides as before.
 */
import { NO_POLICY_CARD } from '@/lib/agentic/policy-card';
import { approvalTerms } from '@/lib/agentic/approval-tiering';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, forbidden, notFound } from '@/lib/errors/types';
import { moduleProposalActionOfTool, moduleProposalActions, type RegisteredProposalAction } from '@/lib/modules/agent-proposals';

import { logEvent } from '../events/audit';
import { assertAgentGovernanceWrite } from '../policies/agent-governance.policies';
import { RegisteredAgentToolRepository } from '../repositories/RegisteredAgentToolRepository';
import { isPersonContext } from '../request-context-kind';
import { AgentToolGrantSchema } from '../schemas/agent-registry.schemas';
import type { RequestContext } from '../types';
import { approvalInputsOf } from './agent-proposals';

/**
 * A rule of the agent's own that asks for a person's approval.
 *
 *   - NO_POLICY_CARD: it has none, so nobody said it may do without.
 *   - POLICY_CARD: its card asks for one approver or two.
 *   - NOT_ASSESSED: nobody assessed its risk.
 *   - RISK_TIER: its tier asks for one.
 *   - AUTONOMY_LEVEL: it is registered to run unattended, which asks for two.
 */
export type AutomaticObstacle = 'NO_POLICY_CARD' | 'POLICY_CARD' | 'NOT_ASSESSED' | 'RISK_TIER' | 'AUTONOMY_LEVEL';

const mayBeAutomatic = (ctx: RequestContext, action: RegisteredProposalAction) =>
    action.automatic !== undefined && (ctx.heldModules ?? []).includes(action.module);

/** The tools the switch exists for in this workspace. */
export function automaticToolNames(ctx: RequestContext): string[] {
    return moduleProposalActions()
        .filter((a) => mayBeAutomatic(ctx, a))
        .map((a) => a.toolName);
}

/** Every rule that asks for a person before this agent's proposals are made, as its proposals would be held to them now. Empty where none does. */
export async function automaticObstacles(db: PrismaTx, ctx: RequestContext, agentId: string): Promise<AutomaticObstacle[]> {
    const card = await db.agentPolicyCard.findFirst({ where: { tenantId: ctx.tenantId, agentId }, select: { currentVersion: true } });
    const inputs = await approvalInputsOf(db, ctx, { agentId, policyCardVersion: card?.currentVersion ?? NO_POLICY_CARD, proposedViaKeyId: null });
    return approvalTerms(inputs)
        .filter((term) => term.rung !== 'AUTO_APPROVAL')
        .map((term) => {
            switch (term.name) {
                case 'NO_POLICY_CARD':
                case 'AUTONOMY_LEVEL':
                    return term.name;
                case 'RISK_TIER':
                    return inputs.agent?.riskTier ? 'RISK_TIER' : 'NOT_ASSESSED';
                default:
                    return 'POLICY_CARD';
            }
        });
}

/** ON is an Owner's own act, and no credential's. See the header. */
function assertCanTurnOn(ctx: RequestContext): void {
    if (ctx.appPermissions?.admin?.owner_management !== true || ctx.role !== 'OWNER') {
        throw forbidden('Only the workspace’s Owner can let an agent use a tool without an approval.');
    }
    if (!isPersonContext(ctx)) {
        throw forbidden('A person lets an agent use a tool without an approval, never a credential.');
    }
}

function record(db: PrismaTx, ctx: RequestContext, agentId: string, toolName: string, on: boolean) {
    return logEvent(db, ctx, {
        action: on ? 'AGENT_TOOL_AUTOMATIC_ON' : 'AGENT_TOOL_AUTOMATIC_OFF',
        entityType: 'RegisteredAgent',
        entityId: agentId,
        detailsJson: {
            category: 'access',
            entityName: 'RegisteredAgentTool',
            operation: 'update',
            summary: on
                ? `Agent ${agentId} may use "${toolName}" without an approval`
                : `Agent ${agentId} may no longer use "${toolName}" without an approval`,
            after: { toolName, automatic: on },
        },
    });
}

/** Let the agent use a tool it holds without an approval. Saying it twice changes and records nothing. */
export async function letAgentToolWriteAutomatically(ctx: RequestContext, agentId: string, input: unknown) {
    assertCanTurnOn(ctx);
    const { toolName } = AgentToolGrantSchema.parse(input);
    const action = moduleProposalActionOfTool(toolName);
    if (action === null || !mayBeAutomatic(ctx, action)) {
        throw badRequest('What an agent asks for with this tool always waits for a person.', { reason: 'TOOL_NEVER_AUTOMATIC' });
    }

    return runInTenantContext(ctx, async (db) => {
        // Retirement deletes the grants in the transaction that retires, so a grant is an agent that is not.
        const grant = await RegisteredAgentToolRepository.find(db, ctx, agentId, toolName);
        if (!grant) throw notFound('That tool is not granted to this agent');
        const obstacles = await automaticObstacles(db, ctx, agentId);
        if (obstacles.length > 0) {
            throw badRequest('The agent’s own rules ask for a person’s approval, so it cannot use a tool without one.', { reason: 'APPROVAL_ASKED', obstacles });
        }
        if (await RegisteredAgentToolRepository.setAutomatic(db, ctx, agentId, toolName, true, new Date())) await record(db, ctx, agentId, toolName, true);
        return { agentId, toolName, automatic: true };
    });
}

/** Have a person decide again. */
export async function stopAgentToolWritingAutomatically(ctx: RequestContext, agentId: string, toolName: string) {
    assertAgentGovernanceWrite(ctx, 'agent_tool_exposure');
    return runInTenantContext(ctx, async (db) => {
        if (await RegisteredAgentToolRepository.setAutomatic(db, ctx, agentId, toolName, false, new Date())) await record(db, ctx, agentId, toolName, false);
        // A grant that is gone took the switch with it, which is what was asked for.
        return { agentId, toolName, automatic: false };
    });
}
