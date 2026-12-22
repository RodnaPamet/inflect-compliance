/**
 * MAY THIS JOURNALLED WRITE STILL LEAVE, NOW THAT ITS AGENT MAY BE STOPPED?
 *
 * A write is opened in one transaction and sent in another, minutes later. The
 * kill switch, the agent's status and its circuit breaker were asked when the
 * tool was called; this asks them again at the send, for every sender: the
 * dispatch pass, the A2A send and the in-run Work IQ send. One function, so no
 * two senders can disagree about what "stopped" means.
 *
 *   PLATFORM or TENANT kill   nothing leaves, whoever authorised it. That
 *                             switch stops the workspace's agent activity, and
 *                             an approved write is still an agent's.
 *   AGENT kill, an agent      a write opened WITHOUT a person (AUTOMATIC) does
 *   that is not ACTIVE, or    not leave: the agent's standing was its only
 *   an OPEN breaker           authority besides the template. A write a PERSON
 *                             approved does leave. Stopping an agent takes
 *                             nothing back from the review queue, so what a
 *                             person decided there stands on that decision.
 *
 * An A2A task is the exception to the last line for an AGENT kill
 * (`agentKillHoldsApproved`): it goes to another organisation in that agent's
 * name, so killing the agent holds an approved one too.
 *
 * The one row a kill does not hold is the orphan pass's own disable of a
 * contained agent's service principal (#3671). It is part of the stop, it is
 * opened by a job and names no agent, and its own send precondition still
 * bounds it to the principal of a contained agent.
 *
 * A read that FAILS propagates. No stop is assumed clear because it could not
 * be read, and the caller has claimed and sent nothing.
 *
 * @module app-layer/usecases/external-write-agent-stop
 */
import { readBreakerLatch } from '@/lib/agentic/circuit-breaker-store';
import { resolveKillState } from '@/lib/agentic/kill-switch';
import { SERVICE_PRINCIPAL_DISABLE_TOOL } from '@/lib/agentic/service-principal-disable';
import { runInTenantContext } from '@/lib/db-context';
import { coerceStoredMode } from '@/lib/integrations/external-write-ladder';

import type { RequestContext } from '../types';

/** What the rule reads from the journal row. */
export interface AgentStopRow {
    readonly agentId: string | null;
    readonly mode: string;
    readonly advertisedToolName: string;
}

export interface AgentStopRefusal {
    readonly code: 'AGENT_KILLED' | 'AGENT_NOT_ACTIVE' | 'BREAKER_OPEN';
    /** Goes on the journal row, for the person who reads it. */
    readonly detail: string;
}

/** `null` when the row may still be sent. */
export async function agentStopRefusalAtSend(
    ctx: RequestContext,
    row: AgentStopRow,
    options: { agentKillHoldsApproved?: boolean } = {},
): Promise<AgentStopRefusal | null> {
    if (row.agentId === null && row.advertisedToolName === SERVICE_PRINCIPAL_DISABLE_TOOL) return null;

    const personApproved = coerceStoredMode(row.mode) === 'PROPOSE_ONLY';

    const kill = await resolveKillState(ctx.tenantId, row.agentId);
    if (kill && !(kill.scope === 'AGENT' && personApproved && !options.agentKillHoldsApproved)) {
        return {
            code: 'AGENT_KILLED',
            detail: `A ${kill.scope} kill switch is in force, so this was not sent.`,
        };
    }

    if (personApproved || row.agentId === null) return null;

    const agentId = row.agentId;
    const agent = await runInTenantContext(ctx, (db) =>
        db.registeredAgent.findFirst({
            where: { id: agentId, tenantId: ctx.tenantId, deletedAt: null },
            select: { status: true },
        }),
    );
    // An allowlist, as at every other door: a status added later refuses.
    if (agent?.status !== 'ACTIVE') {
        return {
            code: 'AGENT_NOT_ACTIVE',
            detail:
                'The agent that opened this is not active any more, and no person approved it, so it '
                + 'was not sent.',
        };
    }

    // No latch row is an agent the breaker has not observed yet, which is not a stop.
    const latch = await readBreakerLatch(ctx.tenantId, agentId);
    if (latch?.state === 'OPEN') {
        return {
            code: 'BREAKER_OPEN',
            detail:
                'The circuit breaker is open on the agent that opened this, and no person approved it, '
                + 'so it was not sent.',
        };
    }
    return null;
}
