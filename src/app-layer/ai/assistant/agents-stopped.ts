/**
 * The stop switch, for a person's assistant (Islestone module 6.6a; H6).
 *
 * A stopped workspace, or a stopped platform, refused each tool the assistant
 * called and left its model running: the loop told the model that the data could
 * not be read and called it again, up to six times. The person got a poor answer
 * that still cost, and the audit trail an escalated refusal under their name for
 * every try.
 *
 * QUESTION 1 OF THE PLAN (6.6) STANDS HERE ALONE: may the stop of a workspace,
 * or of the platform, stop the assistant too? Built as recommended, yes. With
 * `false` the assistant goes on as it did, and only the funnel refuses.
 *
 * The switch of one agent says nothing about a person: `agentId` is null for a
 * session, and `resolveKillState` then asks about the two wider scopes only. An
 * agent's own key that asks the assistant is stopped with its agent.
 *
 * Read uncached at every step and never caught, for the reasons `kill-switch.ts`
 * gives: a switch that cannot be read ends the turn as one that failed.
 */
import type { RequestContext } from '@/app-layer/types';
import { resolveKillState } from '@/lib/agentic/kill-switch';
import { logger } from '@/lib/observability/logger';

export const AGENT_STOP_ENDS_ASSISTANT = true;

/** Does a stop in force end this caller's turn now? */
export async function assistantStopped(ctx: RequestContext): Promise<boolean> {
    if (!AGENT_STOP_ENDS_ASSISTANT) return false;
    const kill = await resolveKillState(ctx.tenantId, ctx.agentId ?? null);
    if (kill === null) return false;
    logger.info('assistant.stopped_with_the_agents', { component: 'assistant', tenantId: ctx.tenantId, scope: kill.scope });
    return true;
}
