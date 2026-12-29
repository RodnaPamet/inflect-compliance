/**
 * The agents of a work item and its comments: the one a comment asked, and the
 * one that wrote a comment, or made the item, by itself.
 *
 * The agent a work item's comment asked (Islestone module 6.3d). A comment's
 * `agentMention` node means something only where an entry of an agent session
 * names the comment (`DelegateEntry.commentId`), as a person's mention does only
 * with its row: a reader's page shows the agent as asked by this and never by
 * the text. The ask itself is `./work-item-collab.ts`'s.
 *
 * A comment an agent wrote with nobody deciding (6.3e) has the person it worked
 * for as its author, with whose rights it was written, and every reader is told
 * the agent beside them. So is an item it made so. What a person approved is that
 * person's own act.
 */
import { DelegateRepository } from '@/app-layer/repositories/pm/DelegateRepository';
import { PmProposalResultRepository } from '@/app-layer/repositories/pm/PmProposalResultRepository';
import type { RequestContext } from '@/app-layer/types';
import { readModuleAgentNames } from '@/app-layer/usecases/module-agents';
import type { PrismaTx } from '@/lib/db-context';
import type { AskedAgent, WritingAgent } from '@/lib/pm/delegate/types';

/** The agent each of these comments asked, by the comment's id; one that asked none is absent. */
export async function askedAgentsOf(db: PrismaTx, ctx: RequestContext, commentIds: readonly string[]): Promise<Map<string, AskedAgent>> {
    const asked = await DelegateRepository.askedInComments(db, ctx, commentIds);
    const names = await readModuleAgentNames(db, ctx, asked.map((a) => a.agentId));
    return new Map(asked.map(({ commentId, agentId, sessionId }) => [commentId, { id: agentId, name: names.get(agentId) ?? null, sessionId }]));
}

/** The agent that wrote each of these comments by itself (6.3e), by the comment's id; any other comment is absent. */
export async function writingAgentsOf(db: PrismaTx, ctx: RequestContext, commentIds: readonly string[]): Promise<Map<string, WritingAgent>> {
    const wrote = await PmProposalResultRepository.automaticComments(db, ctx, commentIds);
    const names = await readModuleAgentNames(db, ctx, wrote.map((w) => w.agentId));
    return new Map(wrote.map(({ commentId, agentId }) => [commentId, { id: agentId, name: names.get(agentId) ?? null }]));
}

/** The agent that made the work item by itself (6.3e), or null. Its name is asked only where there is one. */
export async function makingAgentOf(db: PrismaTx, ctx: RequestContext, workItemId: string): Promise<WritingAgent | null> {
    const id = await PmProposalResultRepository.automaticItem(db, ctx, workItemId);
    return id === null ? null : { id, name: (await readModuleAgentNames(db, ctx, [id])).get(id) ?? null };
}
