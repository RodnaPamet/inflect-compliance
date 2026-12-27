/**
 * What a work item's agents proposed, on the item's own page (Islestone module
 * 6.3e; Islestone's ADR 0003, section 4): how each proposal stands and what one
 * that waits would change, for whoever reads the item, and who may decide it
 * there. The proposal and the decision are the Platform's
 * (`usecases/module-agent-proposals.ts`); this is what the module knows of them:
 * which session named it, and whether the reader sees what it is about.
 *
 * An agent reads as its own principal, so it may propose about an item or a
 * project this reader does not see. What such a proposal says is left out: its
 * title, its people and its text are that item's.
 */
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { DelegateRepository, type DelegateSessionRow } from '@/app-layer/repositories/pm/DelegateRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { WorkItemRepository, type WorkItemGateRow } from '@/app-layer/repositories/pm/WorkItemRepository';
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import { readModuleAgentProposals, waitingModuleProposals, type ProposalsSeen } from '@/app-layer/usecases/module-agent-proposals';
import type { PrismaTx } from '@/lib/db-context';
import { proposalSubject } from '@/lib/modules/pm/agent-proposals';
import { mayReadAgentActivity } from '@/lib/permissions';
import { DELEGATE_LIMITS, type DelegateProposalDto } from '@/lib/pm/delegate/types';

/**
 * Whether the person may decide on the item's page what its agent proposes: the
 * item's assignee, who answers for it, and whoever may open the review queue,
 * where they could do the same. What each proposal asks of them comes on top.
 */
export function mayDecideProposals(ctx: RequestContext, item: Pick<WorkItemGateRow, 'assigneeId'>): boolean {
    return isPersonContext(ctx) && (item.assigneeId === ctx.userId || mayReadAgentActivity(ctx.appPermissions?.admin));
}

/**
 * Of these proposals, those about an item or a project the reader sees. On an
 * item's page its own item (`itemId`) is one of them: it was read for them.
 * Where no page stands around the proposals (6.4c), every item is asked for.
 */
export function proposalsSeen(db: PrismaTx, ctx: RequestContext, itemId: string | null = null): ProposalsSeen {
    return async (proposals) => {
        const about = proposals.map(({ id, stored }) => ({ id, subject: proposalSubject(stored) }));
        const itemIds = [...new Set(about.flatMap(({ subject }) => ('workItemId' in subject ? [subject.workItemId] : (subject.parentId ?? []))))].filter((id) => id !== itemId);
        const projectIds = [...new Set(about.flatMap(({ subject }) => ('projectId' in subject ? [subject.projectId] : [])))];
        const v = itemIds.length + projectIds.length > 0 ? await visibleProjects(ctx, db) : null;
        const others = v && itemIds.length > 0 ? await WorkItemRepository.findVisibleByIds(db, ctx, v, itemIds) : [];
        const items = new Set([...(itemId === null ? [] : [itemId]), ...others.map((i) => i.id)]);
        const projects = new Set((v ? await ProjectRepository.visibleByIds(db, ctx, v, projectIds) : []).map((p) => p.id));
        return new Set(
            about.flatMap(({ id, subject }) => {
                const seen = 'workItemId' in subject ? items.has(subject.workItemId) : projects.has(subject.projectId) && (subject.parentId === null || items.has(subject.parentId));
                return seen ? [id] : [];
            }),
        );
    };
}

/** What these sessions of the item proposed, in the order it was named, for this reader. */
export async function proposalsOfSessions(db: PrismaTx, ctx: RequestContext, itemId: string, sessions: ReadonlyArray<Pick<DelegateSessionRow, 'id'>>): Promise<DelegateProposalDto[]> {
    const named = await DelegateRepository.proposalsNamed(db, ctx, sessions.map((s) => s.id), DELEGATE_LIMITS.proposalsShown);
    const proposals = await readModuleAgentProposals(db, ctx, 'PM', named.map((n) => n.proposalId), proposalsSeen(db, ctx, itemId));
    // An agent may name one proposal in two entries; it is one decision, where it was named first.
    const first = new Map<string, string>();
    for (const { sessionId, proposalId } of named) if (!first.has(proposalId)) first.set(proposalId, sessionId);
    return [...first].flatMap(([proposalId, sessionId]) => {
        const view = proposals.get(proposalId);
        return view ? [{ ...view, sessionId }] : [];
    });
}

/** How many proposals of each of these sessions wait for a person now; one without any is absent. */
export async function waitingProposalsBySession(db: PrismaTx, ctx: RequestContext, sessionIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
    const named = await DelegateRepository.proposalsNamed(db, ctx, [...new Set(sessionIds)], DELEGATE_LIMITS.proposalsShown);
    const waiting = await waitingModuleProposals(db, ctx, 'PM', named.map((n) => n.proposalId));
    const bySession = new Map<string, Set<string>>();
    for (const { sessionId, proposalId } of named) if (waiting.has(proposalId)) bySession.set(sessionId, (bySession.get(sessionId) ?? new Set()).add(proposalId));
    return new Map([...bySession].map(([sessionId, ids]) => [sessionId, ids.size]));
}
