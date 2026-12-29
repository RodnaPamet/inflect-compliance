/**
 * What the product's assistant suggested to a person, where they asked for it
 * (Islestone module 6.4c; Islestone's ADR 0003, section 4): the change each
 * suggestion would make, how it stands, and the person's decision on it. A
 * suggestion is a proposal in the one review queue, which carries the decision
 * out with everything it asks (`usecases/module-agent-proposals.ts`); this is
 * what the module knows of it: whether the person sees what it is about, and
 * the item to lead them to.
 *
 * Only the person who asked is answered here. A suggestion of somebody else, of
 * another workspace, or about an item or a project they do not see reads as one
 * that never was.
 */
import { assertActingAsPerson } from '@/app-layer/policies/person-only.policies';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { PmPlanResultRepository } from '@/app-layer/repositories/pm/PmPlanResultRepository';
import { PmProposalResultRepository } from '@/app-layer/repositories/pm/PmProposalResultRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import { decideModuleAgentProposal, readAskedModuleProposals } from '@/app-layer/usecases/module-agent-proposals';
import type { PrismaTx } from '@/lib/db-context';
import { notFound } from '@/lib/errors/types';
import type { ModuleProposalDecision } from '@/lib/modules/agent-proposal-view';
import { proposalSubject } from '@/lib/modules/pm/agent-proposals';
import { mayReadAgentActivity } from '@/lib/permissions';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { ASKER_DECIDES, SUGGESTIONS_MAX, type SuggestionDto, type SuggestionsDto } from '@/lib/pm/suggestions/types';

import { proposalsSeen } from './delegate-proposals';
import { refusePm } from './policy';
import { keyOf } from './work-item-shared';

/** Whether the person who asked may decide it here: by the owner's answer, or as somebody who may open the review queue and could do it there. */
function mayDecideSuggestions(ctx: RequestContext): boolean {
    return isPersonContext(ctx) && (ASKER_DECIDES || mayReadAgentActivity(ctx.appPermissions?.admin));
}

async function suggestionsIn(db: PrismaTx, ctx: RequestContext, ids: readonly string[]): Promise<SuggestionDto[]> {
    const asked = await readAskedModuleProposals(db, ctx, 'PM', ids, proposalsSeen(db, ctx));
    if (asked.length === 0) return [];
    // An approval that broke off after its write names nothing on the proposal, but the module's own
    // row, written with the item or the comment, says that it was made.
    const unsure = asked.filter(({ view, createdEntityId }) => view.state === 'APPROVED' && createdEntityId === null).map(({ view }) => view.id);
    const recorded = await PmProposalResultRepository.itemsOf(db, ctx, unsure);
    const planned = await PmPlanResultRepository.madeAmong(db, ctx, unsure);
    const about = asked.map(({ view, stored, createdEntityId }) => {
        const subject = stored && proposalSubject(stored);
        const made = view.state === 'APPROVED' && (createdEntityId !== null || recorded.has(view.id) || planned.has(view.id));
        // A plan makes many items and a schedule change moves many; what leads to them is their project.
        if (view.moduleAction === 'plan' || view.moduleAction === 'schedule_change') return { view, made, itemId: null, projectId: subject && 'projectId' in subject ? subject.projectId : null };
        // What approving a new item wrote is the item; for the rest the item was there.
        const itemId = subject && 'workItemId' in subject ? subject.workItemId : (createdEntityId ?? recorded.get(view.id) ?? null);
        return { view, made, itemId, projectId: null };
    });
    const itemIds = [...new Set(about.flatMap(({ itemId }) => itemId ?? []))];
    const projectIds = [...new Set(about.flatMap(({ projectId }) => projectId ?? []))];
    const v = itemIds.length + projectIds.length > 0 ? await visibleProjects(ctx, db) : null;
    const items = new Map((v && itemIds.length > 0 ? await WorkItemRepository.findVisibleByIds(db, ctx, v, itemIds) : []).map((i) => [i.id, { id: i.id, key: keyOf(i), title: i.title }]));
    const projects = new Map((v ? await ProjectRepository.visibleByIds(db, ctx, v, projectIds) : []).map((p) => [p.id, { id: p.id, keyPrefix: p.keyPrefix, name: p.name }]));
    const mayDecide = mayDecideSuggestions(ctx);
    return about.map(({ view, itemId, projectId, made }) => ({ ...view, mayDecide, made, item: (itemId && items.get(itemId)) || null, project: (projectId && projects.get(projectId)) || null }));
}

/** The reader's own suggestions among these ids, as they stand now. */
export async function getSuggestions(ctx: RequestContext, ids: readonly string[]): Promise<SuggestionsDto> {
    await assertCanReadWorkItems(ctx);
    return { suggestions: await runInPmReadContext(ctx, (db) => suggestionsIn(db, ctx, ids.slice(0, SUGGESTIONS_MAX))) };
}

/**
 * Approve or reject one, as the person who asked for it. It is read again for
 * them first, so nobody decides what they are not shown; the decision is the
 * review queue's own, and the change is made as the person, as if they had made
 * it by hand. A second request for what this person already did, sent when the
 * first one's answer was lost, is answered with how it stands: nothing is
 * written twice. Any other late decision is the queue's to refuse.
 *
 * The answer is the read above, for this one: empty where the person no longer
 * sees what they have just changed.
 */
export async function decideSuggestion(ctx: RequestContext, proposalId: string, decision: ModuleProposalDecision): Promise<SuggestionsDto> {
    assertActingAsPerson(ctx, 'Deciding what the assistant suggested');
    const now = await getSuggestions(ctx, [proposalId]);
    const [suggestion] = now.suggestions;
    if (!suggestion) throw notFound('Proposal not found');
    if (!suggestion.mayDecide) {
        return refusePm(ctx, 'Suggestion', proposalId, 'PM_SUGGESTION_ASKER_MAY_NOT_DECIDE', 'A person who may open the review queue decides this suggestion.');
    }
    const done = decision === 'approve' ? suggestion.state === 'APPROVED' && suggestion.made : suggestion.state === 'REJECTED';
    if (done && suggestion.decidedByUserId === ctx.userId) return now;
    await decideModuleAgentProposal(ctx, suggestion, decision);
    return getSuggestions(ctx, [proposalId]);
}
