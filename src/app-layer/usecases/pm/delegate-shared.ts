/**
 * What both kinds of agent session share (Islestone module 6.3): whether the
 * person whose authority an agent works under still stands, and what follows an
 * end that no person made. An agent that runs elsewhere works through
 * `./delegated-work.ts`, one that runs here through `./delegate-runs.ts`.
 */
import { resolveMemberContext } from '@/app-layer/context-system';
import { logEvent } from '@/app-layer/events/audit';
import { mayDelegateWorkItems } from '@/app-layer/policies/pm/work-item';
import type { DelegateEnding, DelegateSessionRow } from '@/app-layer/repositories/pm/DelegateRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

import { ringDelegateEnded } from './bells';

const JOB = 'pm-delegate-session-sweep';

/** Whoever handed the item over, with their membership and role as they are now; null when they may no longer hand work to agents. */
export async function starterContext(tenantId: string, userId: string): Promise<RequestContext | null> {
    const starter = await resolveMemberContext({ tenantId, userId, job: JOB });
    return starter !== null && mayDelegateWorkItems(starter) ? starter : null;
}

/** What follows an end the agent, its run or the job made: its audit entry, and the people told. */
export async function followAgentEnd(db: PrismaTx, ctx: RequestContext, session: DelegateSessionRow, ending: DelegateEnding): Promise<void> {
    await logEvent(db, ctx, {
        action: 'WORK_ITEM_DELEGATE_SESSION_ENDED',
        entityType: 'WorkItem',
        entityId: session.workItemId,
        details: 'An agent session on a work item ended',
        detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'updated', changedFields: ['delegateSession'] },
        metadata: {
            delegateAgentId: session.agentId,
            delegateSessionId: session.id,
            status: ending.status,
            endReason: ending.endReason,
            ...(ending.startRefusal ? { startRefusal: ending.startRefusal } : {}),
        },
    });
    ringDelegateEnded(db, ctx, session, ending.endReason);
}
