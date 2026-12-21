/**
 * THE CODE-EXECUTION SWITCH, AS A REFUSAL (agent code execution, Step 4:
 * `docs/agent-code-execution-design.md`, "Who may use it: four keys and a
 * brake", keys 1 and 2).
 *
 * The switch is a WORKSPACE's to decide: an owner's toggle on Admin → AI
 * features, which the operator's `AGENT_CODE_EXECUTION` overrides when it is
 * set (`codeExecutionDecisionFor` in `agent-switches-policy.ts`, the one
 * reader). This module turns an OFF answer into the one refusal every surface
 * gives, by the same name:
 *
 *   - granting `run_code` to an agent in the register;
 *   - saving, versioning or approving a profile version that names it;
 *   - starting a run of such a version (admission);
 *   - every `run_code` call (the tool's arm, after the brake).
 *
 * A run already moving when the switch goes off is not offered the tool on its
 * next segment (`CODE_EXECUTION_OFF`, an omission the run records), and a call
 * the model makes anyway is refused here.
 *
 * OFF KEEPS THE SET-UP. Nothing here revokes a grant or touches a version:
 * turning the switch back on lets them work again, and revoking a grant is
 * always allowed.
 *
 * @module lib/agentic/code-execution/switch
 */
import { ConflictError } from '@/lib/errors/types';

import type { CodeExecutionBasis, CodeExecutionDecision } from '../agent-switches';
import { codeExecutionDecisionFor } from '../agent-switches-policy';

/** The name every code-execution refusal carries while the switch is off. */
export const CODE_EXECUTION_OFF = 'CODE_EXECUTION_OFF';

/** The sentence for an OFF answer, naming who can change it. */
export function codeExecutionOffMessage(basis: CodeExecutionBasis): string {
    if (basis === 'DEPLOYMENT_OFF') return 'Agent code execution is turned off for every workspace by this deployment\'s operator.';
    if (basis === 'PLAN_EXCLUDES') return 'Agent code execution is not included in this workspace\'s plan. The Pro and Enterprise plans include it.';
    return 'Agent code execution is turned off for this workspace. An owner turns it on under Admin, AI features.';
}

/** The refusal, for a decision that is off. */
export function codeExecutionOffError(decision: CodeExecutionDecision): ConflictError {
    return new ConflictError(`${CODE_EXECUTION_OFF}: ${codeExecutionOffMessage(decision.basis)}`, {
        reason: CODE_EXECUTION_OFF,
        basis: decision.basis,
    });
}

/** Refuse unless agent code execution is on for this workspace. */
export async function assertCodeExecutionOn(
    tenant: { readonly tenantId: string } | { readonly tenantSlug: string },
): Promise<void> {
    const decision = await codeExecutionDecisionFor(tenant);
    if (!decision.on) throw codeExecutionOffError(decision);
}
