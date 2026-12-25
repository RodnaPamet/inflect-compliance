/**
 * Who has the assistant, asked of a request's context (Islestone module 6.4d):
 * the one function (`src/lib/modules/assistant-access.ts`) with the two facts a
 * context does not carry, the workspace's module policy and the deployment's
 * switch. The feature gate asks the same function without the policy, because
 * it may read nothing before it refuses (`feature-gate.ts`).
 */
import { ASSISTANT_ROLE_REASON, assistantCallerOf, isAssistantOpenToModules } from '@/app-layer/ai/assistant/asker';
import type { AiGateRefusal } from '@/app-layer/ai/risk-assessment/feature-gate';
import type { RequestContext } from '@/app-layer/types';
import { forbidden } from '@/lib/errors/types';
import { assistantAccess, assistantReach, type AssistantAccess, type AssistantReach } from '@/lib/modules/assistant-access';
import { readPolicyOf } from '@/lib/server/module-policy-surface.server';

/** What the assistant is for this caller now, or `null`. */
export async function assistantAccessOf(ctx: RequestContext): Promise<AssistantAccess | null> {
    return assistantAccess(assistantCallerOf(ctx), { policy: await readPolicyOf(ctx), modulesOpen: isAssistantOpenToModules() });
}

/** The same, refusing whoever does not have it. The text names no product: it may be read where there is only a module. */
export async function requireAssistantAccess(ctx: RequestContext): Promise<AssistantAccess> {
    const access = await assistantAccessOf(ctx);
    if (access === null) throw forbidden(ASSISTANT_ROLE_REASON, { reason: 'AI_ROLE_REQUIRED' satisfies AiGateRefusal });
    return access;
}

/** What the assistant is in this workspace, for its settings page. */
export async function assistantReachOf(ctx: RequestContext): Promise<AssistantReach> {
    return assistantReach(ctx.heldModules, { policy: await readPolicyOf(ctx), modulesOpen: isAssistantOpenToModules() });
}
