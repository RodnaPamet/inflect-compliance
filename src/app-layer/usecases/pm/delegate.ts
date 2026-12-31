/**
 * A work item's delegate, from the person's side (Islestone module 6.3a;
 * Islestone's ADR 0003): hand an item to an agent, answer it, stop it, take it
 * off the item. The agent's own side is `./delegated-work.ts` for one that runs
 * elsewhere, and `./delegate-runs.ts` for one that runs here (6.3c).
 *
 * The rules, held here and by the database together:
 *
 *   - the assignee stays a person and answers for the work. Handing over an item
 *     nobody is assigned to makes the person its assignee first; an item whose
 *     assignee is taken away loses its delegate in the same statement;
 *   - only a signed-in person hands work to an agent here (`pm_work_items.delegate`),
 *     never an API key or an agent. A rule does it with the rights of the person who
 *     saved it (6.3d, `./automation-actions.ts`), and the session says so. The item's
 *     assignee may also answer and stop an agent another person put on it;
 *   - one live session per item. Handing it to another agent ends the first
 *     one's session; the same agent is answered, not started twice;
 *   - an agent is offered only while it could work: active, not stopped, and
 *     either one that runs here, by an approved version a module may start and
 *     that reads work items, or one with a key that reads work items and the
 *     three session tools. One that is both runs here;
 *   - handing an item to one that runs here starts its run, and writing to it
 *     starts the next, both after the commit; stopping it stops its run.
 *
 * What a person writes to an agent, and what it writes back, is in the session
 * alone, encrypted: an audit entry carries ids and closed codes, and a bell
 * (`./bells.ts`) that there is something to read, never what.
 */
import { logEvent } from '@/app-layer/events/audit';
import { assertActingAsPerson } from '@/app-layer/policies/person-only.policies';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanDelegateWorkItems, assertCanReadWorkItems, mayCommentOnWorkItems, mayDelegateWorkItems } from '@/app-layer/policies/pm/work-item';
import { AutomationRuleRepository } from '@/app-layer/repositories/pm/AutomationRuleRepository';
import { DelegateRepository, type DelegateEntryRow, type DelegateSessionRow } from '@/app-layer/repositories/pm/DelegateRepository';
import { CommentRepository } from '@/app-layer/repositories/pm/WorkItemCollabRepository';
import { WorkItemRepository, type WorkItemGateRow } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import { decideModuleAgentProposal } from '@/app-layer/usecases/module-agent-proposals';
import { readModuleAgentRuns, readModuleSubjectRunTokens } from '@/app-layer/usecases/module-agent-runs';
import { readModuleAiStanding } from '@/app-layer/usecases/module-ai-use';
import { readModuleAgents, type ModuleAgent } from '@/app-layer/usecases/module-agents';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest, notFound } from '@/lib/errors/types';
import type { ModuleProposalDecision } from '@/lib/modules/agent-proposal-view';
import { MODULE_AGENT_RUN_RETENTION_DAYS, type ModuleRunRefusal, type ModuleRunStanding } from '@/lib/modules/agent-run-types';
import { mayReadAgentActivity } from '@/lib/permissions';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import {
    DELEGATE_LIMITS,
    type DelegateEndReason,
    type DelegateEntryDto,
    type DelegateOption,
    type DelegateSessionDto,
    type WorkItemDelegateDto,
} from '@/lib/pm/delegate/types';

import { ringDelegateEnded } from './bells';
import { agentsToHand, askAgentInTx, cleanPrompt, followAsk, nothingLive, writeToAgentInTx } from './delegate-ask';
import { mayDecideProposals, proposalsOfSessions } from './delegate-proposals';
import { startDelegateRun, stopEndedRuns } from './delegate-runs';
import { refusePm } from './policy';
import { unknownKeysIn } from './unknown-keys';
import { keyOf, loadVisibleItem, loadWritableItem, throwWriteConflict } from './work-item-shared';

/** Whether the person may answer and stop the item's agent: whoever may delegate, and the item's assignee. */
function maySteer(ctx: RequestContext, item: Pick<WorkItemGateRow, 'assigneeId'>): boolean {
    return mayDelegateWorkItems(ctx) || (item.assigneeId === ctx.userId && mayCommentOnWorkItems(ctx));
}

/** The entries the page shows of an item's sessions, by session; one written in a comment says whether that is still there. */
async function entriesShown(db: PrismaTx, ctx: RequestContext, workItemId: string, sessions: readonly DelegateSessionRow[]): Promise<ReadonlyMap<string, DelegateEntryDto[]>> {
    const entries = await DelegateRepository.entriesOf(db, ctx, sessions, DELEGATE_LIMITS.entriesShown);
    const all = [...entries.values()].flat();
    const comments = await CommentRepository.liveIds(db, ctx, workItemId, all.flatMap((e) => e.commentId ?? []));
    // Of an agent's own words alone. What a person wrote is theirs to know.
    const byAgent = all.filter((e) => e.authorUserId === null);
    const found = byAgent.length === 0 ? [] : await unknownKeysIn(db, ctx, await visibleProjects(ctx, db), byAgent.map((e) => e.entryText));
    const unknownKeys = new Map(byAgent.map((e, i) => [e.id, found[i]!]));
    const toDto = (e: DelegateEntryRow): DelegateEntryDto => ({
        id: e.id,
        seq: e.seq,
        kind: e.kind,
        authorUserId: e.authorUserId,
        text: e.entryText,
        proposalId: e.proposalId,
        commentId: e.commentId,
        commentDeleted: e.commentId !== null && !comments.has(e.commentId),
        ...(unknownKeys.get(e.id)?.length ? { unknownKeys: unknownKeys.get(e.id) } : {}),
        createdAt: e.createdAt,
    });
    return new Map([...entries].map(([sessionId, rows]) => [sessionId, rows.map(toDto)]));
}

/** A run that has not ended, for the page: its id only for whoever may open agent runs (`/agents/runs`). */
function toRunDto(ctx: RequestContext, run: ModuleRunStanding | undefined): DelegateSessionDto['run'] {
    if (!run || run.state === 'ENDED') return null;
    return { id: mayReadAgentActivity(ctx.appPermissions?.admin) ? run.runId : null, state: run.state };
}

/** The sessions whose runs the Platform still knows all of: a request is deleted by its age, and part of a sum would read as the whole. */
function countedSessions(sessions: readonly DelegateSessionRow[]): string[] {
    const since = Date.now() - MODULE_AGENT_RUN_RETENTION_DAYS * 86_400_000;
    return sessions.flatMap((s) => (s.runsHere && s.createdAt.getTime() > since ? [s.id] : []));
}

/** What a session's answer names beside its own row: by id, the agents, the rules, the runs under way and the tokens used. */
interface NamedBySessions {
    agents: ReadonlyMap<string, ModuleAgent>;
    rules: ReadonlyMap<string, string>;
    runs: ReadonlyMap<string, ModuleRunStanding>;
    tokens: ReadonlyMap<string, number>;
}

function toSessionDto(ctx: RequestContext, s: DelegateSessionRow, { agents, rules, runs, tokens }: NamedBySessions, entries: DelegateEntryDto[]): DelegateSessionDto {
    return {
        id: s.id,
        agent: { id: s.agentId, name: agents.get(s.agentId)?.name ?? null },
        status: s.status,
        startedByUserId: s.startedByUserId,
        startedByRule: s.startedByRuleId ? { id: s.startedByRuleId, name: rules.get(s.startedByRuleId) ?? null } : null,
        createdAt: s.createdAt,
        pickedUpAt: s.pickedUpAt,
        lastSignAt: s.lastSignAt,
        endedAt: s.endedAt,
        endReason: s.endReason as DelegateEndReason | null,
        endedByUserId: s.endedByUserId,
        entries,
        earlierEntries: Math.max(0, s.lastSeq - entries.length),
        runsHere: s.runsHere,
        run: s.endedAt === null && s.runRequestId ? toRunDto(ctx, runs.get(s.runRequestId)) : null,
        tokensUsed: tokens.get(s.id) ?? null,
        // One that ended while it waited for a place ended for another reason, which it carries.
        startRefusal: s.endedAt === null || s.endReason === 'NOT_STARTED' ? (s.startRefusal as ModuleRunRefusal | null) : null,
    };
}

async function readDelegate(db: PrismaTx, ctx: RequestContext, item: Pick<WorkItemGateRow, 'id' | 'assigneeId' | 'delegateAgentId' | 'project'>): Promise<WorkItemDelegateDto> {
    const sessions = await DelegateRepository.listOfItem(db, ctx, item.id, DELEGATE_LIMITS.sessionsShown);
    const startedBy = sessions.flatMap((s) => s.startedByRuleId ?? []);
    const waitedOn = sessions.flatMap((s) => (s.endedAt === null && s.runRequestId ? [s.runRequestId] : []));
    const [entries, agents, runs, tokens, rules, proposals] = await Promise.all([
        entriesShown(db, ctx, item.id, sessions),
        readModuleAgents(db, ctx, [...sessions.map((s) => s.agentId), ...(item.delegateAgentId ? [item.delegateAgentId] : [])]),
        waitedOn.length > 0 ? readModuleAgentRuns(db, ctx, waitedOn) : new Map<string, ModuleRunStanding>(),
        readModuleSubjectRunTokens(db, ctx, 'PM', countedSessions(sessions)),
        startedBy.length > 0 ? AutomationRuleRepository.namesByIds(db, ctx, await visibleProjects(ctx, db), startedBy) : new Map<string, string>(),
        proposalsOfSessions(db, ctx, item.id, sessions),
    ]);
    const agent = item.delegateAgentId ? agents.get(item.delegateAgentId) : undefined;
    const open = item.project.archivedAt === null;
    return {
        delegate: item.delegateAgentId ? { id: item.delegateAgentId, name: agent?.name ?? null, ready: agent?.standing === 'READY' } : null,
        sessions: sessions.map((s) => toSessionDto(ctx, s, { agents, rules, runs, tokens }, entries.get(s.id) ?? [])),
        proposals,
        affordances: { delegate: open && mayDelegateWorkItems(ctx), steer: open && maySteer(ctx, item), decide: open && mayDecideProposals(ctx, item) },
    };
}

/** The item's delegate and its agent sessions, for whoever may read the item. */
export async function getWorkItemDelegate(ctx: RequestContext, workItemId: string): Promise<WorkItemDelegateDto> {
    await assertCanReadWorkItems(ctx, workItemId);
    const read = await runInPmReadContext(ctx, async (db) => readDelegate(db, ctx, await loadVisibleItem(db, ctx, await visibleProjects(ctx, db), workItemId)));
    const live = read.sessions.find((s) => s.endedAt === null);
    const startedByWords = read.affordances.steer && live?.runsHere === true && !live.run;
    return startedByWords && (await monthUsedUp(ctx)) ? { ...read, monthUsedUp: true } : read;
}

/** Whether the plan's AI is used up for the month. The start itself asks again (`startModuleAgentRun`): this is so that nobody is promised one. */
const monthUsedUp = async (ctx: RequestContext) => (await readModuleAiStanding(ctx, 'PM'))?.standing === 'USED_UP';

/** The agents an item can be handed to now, by name. */
export async function listDelegateOptions(ctx: RequestContext): Promise<DelegateOption[]> {
    await assertCanDelegateWorkItems(ctx);
    const agents = await runInPmReadContext(ctx, (db) => agentsToHand(db, ctx));
    const usedUp = agents.some((a) => a.runsHere) && (await monthUsedUp(ctx));
    return agents.map(({ id, name, ownerUserId, runsHere }) => ({ id, name, ownerUserId, runsHere, ...(runsHere && usedUp ? { monthUsedUp: true } : {}) }));
}

/**
 * Hand an item to an agent, with what the person asks of it. The person whose
 * authority the agent works under is the one who hands it over; the item's
 * assignee, when that is somebody else, keeps answering for the item and may
 * stop the agent at once (Islestone's ADR 0003, decision 8).
 *
 * One that runs here is started once the item is handed over. Where it could
 * not start, the item keeps its agent and the session has ended with why.
 */
export async function delegateWorkItem(ctx: RequestContext, workItemId: string, input: { agentId: string; text?: string | null }, expectedVersion?: number): Promise<WorkItemDelegateDto> {
    await assertCanDelegateWorkItems(ctx, workItemId);
    assertActingAsPerson(ctx, 'Handing a work item to an agent');
    const text = cleanPrompt(input.text);
    const { given, asked } = await runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        await loadWritableItem(db, ctx, v, workItemId);
        await WorkItemRepository.lockForWrite(db, ctx, [workItemId]);
        const asked = await askAgentInTx(db, ctx, v, workItemId, { agentId: input.agentId, text, invocation: 'DELEGATION', asUserId: ctx.userId, expectedVersion });
        // An agent that runs here is read again once its run has started, or not.
        return { asked, given: asked.asked ? null : await readDelegate(db, ctx, await loadWritableItem(db, ctx, v, workItemId)) };
    });
    await followAsk(ctx, asked);
    return given ?? getWorkItemDelegate(ctx, workItemId);
}

/** The item for a person who may answer or stop its agent, or the refusal. */
async function steeredItem(db: PrismaTx, ctx: RequestContext, workItemId: string): Promise<WorkItemGateRow> {
    const item = await loadWritableItem(db, ctx, await visibleProjects(ctx, db), workItemId);
    if (!maySteer(ctx, item)) {
        return refusePm(ctx, 'WorkItem', workItemId, 'PM_WORK_ITEMS_DELEGATE_REQUIRED', "Only the item's assignee, or a person who may hand work to agents, writes to its agent or stops it.");
    }
    return item;
}

/**
 * Write to the agent at work: an answer to its question, or a further word. One
 * that runs here is started with it, unless a run is under way: then it is kept,
 * and starts the next one when that ends.
 */
export async function promptDelegate(ctx: RequestContext, workItemId: string, input: { text: string }): Promise<WorkItemDelegateDto> {
    await assertCanReadWorkItems(ctx, workItemId);
    assertActingAsPerson(ctx, 'Writing to an agent on a work item');
    const text = cleanPrompt(input.text);
    if (!text) throw badRequest('A message to an agent needs some text.', { reason: 'DELEGATE_TEXT_EMPTY' });
    const { given, asked } = await runInPmContext(ctx, async (db) => {
        const item = await steeredItem(db, ctx, workItemId);
        const live = await DelegateRepository.liveOfItem(db, ctx, workItemId);
        if (!live) throw nothingLive();
        await DelegateRepository.holdItem(db, ctx, live.id);
        const asked = await writeToAgentInTx(db, ctx, live, { text, authorUserId: ctx.userId });
        return { asked, given: asked ? null : await readDelegate(db, ctx, item) };
    });
    if (asked) await startDelegateRun(ctx, asked);
    return given ?? getWorkItemDelegate(ctx, workItemId);
}

/**
 * Approve or reject, on the item's page, what one of its agents proposed (6.3e;
 * Islestone's ADR 0003, section 4: the assignee decides). The proposal is read
 * again for the person first, so nobody decides what this page does not show
 * them; the decision is the review queue's own, with everything it asks, and
 * the change is made as the person, as if they had made it by hand.
 */
export async function decideDelegateProposal(ctx: RequestContext, workItemId: string, proposalId: string, decision: ModuleProposalDecision): Promise<WorkItemDelegateDto> {
    await assertCanReadWorkItems(ctx, workItemId);
    assertActingAsPerson(ctx, 'Deciding what an agent proposed');
    const proposal = await runInPmReadContext(ctx, async (db) => {
        const item = await loadWritableItem(db, ctx, await visibleProjects(ctx, db), workItemId);
        if (!mayDecideProposals(ctx, item)) {
            return refusePm(ctx, 'WorkItem', workItemId, 'PM_PROPOSAL_ASSIGNEE_DECIDES', "Only the item's assignee, or a person who may open the review queue, decides what its agent proposes.");
        }
        const sessions = await DelegateRepository.listOfItem(db, ctx, item.id, DELEGATE_LIMITS.sessionsShown);
        return (await proposalsOfSessions(db, ctx, item.id, sessions)).find((p) => p.id === proposalId);
    });
    if (!proposal) throw notFound('Proposal not found');
    await decideModuleAgentProposal(ctx, proposal, decision);
    await runInPmContext(ctx, async (db) => DelegateRepository.proposalDecided(db, ctx, workItemId));
    return getWorkItemDelegate(ctx, workItemId);
}

async function auditEnded(db: PrismaTx, ctx: RequestContext, item: WorkItemGateRow, live: DelegateSessionRow | null, changedFields: string[]) {
    const itemKey = keyOf(item);
    await logEvent(db, ctx, {
        action: 'WORK_ITEM_DELEGATE_STOPPED',
        entityType: 'WorkItem',
        entityId: item.id,
        details: `Stopped the agent on work item ${itemKey}`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'updated', changedFields },
        metadata: { delegateAgentId: item.delegateAgentId, delegateSessionId: live?.id ?? null },
    });
}

/** Stop the agent at work, and its run where it runs here. It stays the item's delegate, so it can be handed the item again. */
export async function stopDelegate(ctx: RequestContext, workItemId: string): Promise<WorkItemDelegateDto> {
    await assertCanReadWorkItems(ctx, workItemId);
    assertActingAsPerson(ctx, 'Stopping an agent on a work item');
    const { given, stopped } = await runInPmContext(ctx, async (db) => {
        const item = await steeredItem(db, ctx, workItemId);
        const live = await DelegateRepository.liveOfItem(db, ctx, workItemId);
        if (!live) throw nothingLive();
        if (!(await DelegateRepository.end(db, ctx, live, { status: 'COMPLETE', endReason: 'ENDED_BY_PERSON', endedByUserId: ctx.userId }, new Date()))) throw nothingLive();
        await auditEnded(db, ctx, item, live, ['delegateSession']);
        ringDelegateEnded(db, ctx, live, 'ENDED_BY_PERSON');
        return { given: await readDelegate(db, ctx, item), stopped: live.runsHere ? live.id : null };
    });
    if (stopped) await stopEndedRuns(ctx, stopped);
    return given;
}

/** Take the agent off the item, stopping it, and its run where it runs here, when it is at work. */
export async function removeDelegate(ctx: RequestContext, workItemId: string, expectedVersion?: number): Promise<WorkItemDelegateDto> {
    await assertCanReadWorkItems(ctx, workItemId);
    assertActingAsPerson(ctx, 'Taking an agent off a work item');
    const { given, stopped } = await runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        await steeredItem(db, ctx, workItemId);
        await WorkItemRepository.lockForWrite(db, ctx, [workItemId]);
        const item = await loadWritableItem(db, ctx, v, workItemId);
        if (item.delegateAgentId === null) return { given: await readDelegate(db, ctx, item), stopped: null };
        // Ended as this person's act first: the item's trigger knows no person.
        const live = await DelegateRepository.liveOfItem(db, ctx, workItemId);
        if (live && (await DelegateRepository.end(db, ctx, live, { status: 'COMPLETE', endReason: 'ENDED_BY_PERSON', endedByUserId: ctx.userId }, new Date()))) {
            ringDelegateEnded(db, ctx, live, 'ENDED_BY_PERSON');
        }
        const count = await WorkItemRepository.updateVersioned(db, ctx, v, workItemId, expectedVersion, { delegateAgentId: null });
        if (count === 0) await throwWriteConflict(db, ctx, v, workItemId);
        await auditEnded(db, ctx, item, live, ['delegateAgentId']);
        return { given: await readDelegate(db, ctx, await loadWritableItem(db, ctx, v, workItemId)), stopped: live?.runsHere ? live.id : null };
    });
    if (stopped) await stopEndedRuns(ctx, stopped);
    return given;
}

/**
 * End the sessions a person started, as they leave the workspace (the
 * member-removal hook, in Platform's transaction). The items keep their
 * delegates: another person may hand them over again. A run of theirs here is
 * stopped by the job (`stopEndedRuns`): nothing of the engine's is called from
 * inside another transaction.
 */
export async function endDelegateSessionsOfRemovedMemberInTx(db: PrismaTx, ctx: RequestContext, member: { membershipId: string; userId: string }): Promise<number> {
    const ended = await DelegateRepository.endStartedBy(db, ctx, member.userId, new Date());
    if (ended === 0) return 0;
    await logEvent(db, ctx, {
        action: 'WORK_ITEM_DELEGATE_SESSIONS_ENDED_ON_MEMBER_REMOVAL',
        entityType: 'TenantMembership',
        entityId: member.membershipId,
        details: `Ended ${ended} agent session(s) before removing a member`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'DelegateSession', operation: 'updated', changedFields: ['status'] },
        // The person, by id only (#5950).
        metadata: { targetUserId: member.userId, sessionCount: ended },
    });
    return ended;
}
