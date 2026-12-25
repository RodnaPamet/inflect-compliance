/**
 * The agent a work item's comment asked (Islestone module 6.3d). A comment's
 * `agentMention` node means something only where an entry of an agent session
 * names the comment (`DelegateEntry.commentId`), as a person's mention does only
 * with its row: a reader's page shows the agent as asked by this and never by
 * the text. The ask itself is `./work-item-collab.ts`'s.
 */
import { DelegateRepository } from '@/app-layer/repositories/pm/DelegateRepository';
import type { RequestContext } from '@/app-layer/types';
import { readModuleAgentNames } from '@/app-layer/usecases/module-agents';
import type { PrismaTx } from '@/lib/db-context';
import type { AskedAgent } from '@/lib/pm/delegate/types';

/** The agent each of these comments asked, by the comment's id; one that asked none is absent. */
export async function askedAgentsOf(db: PrismaTx, ctx: RequestContext, commentIds: readonly string[]): Promise<Map<string, AskedAgent>> {
    const asked = await DelegateRepository.askedInComments(db, ctx, commentIds);
    const names = await readModuleAgentNames(db, ctx, asked.map((a) => a.agentId));
    return new Map(asked.map(({ commentId, agentId, sessionId }) => [commentId, { id: agentId, name: names.get(agentId) ?? null, sessionId }]));
}
