/**
 * What the signed-in viewer may do on the Memory page (agent memory, Step 9),
 * read by every agent page that shows the Views menu.
 *
 * The rule is the pure `agentMemoryAffordances`; this reads the session it
 * needs. Server only: it loads the auth stack. A page that already holds the
 * session calls the pure rule itself.
 */
import { getServerSession } from 'next-auth';

import type { RequestContext } from '@/app-layer/types';
import { authOptions } from '@/auth';

import { agentMemoryAffordances, type AgentMemoryAffordances } from './agent-register-affordances';

export async function viewerAgentMemoryAffordances(
    ctx: RequestContext,
    tenantSlug: string,
): Promise<AgentMemoryAffordances> {
    const session = await getServerSession(authOptions);
    return agentMemoryAffordances(ctx, tenantSlug, session?.user);
}
