/**
 * A work item's delegate, from the person's side (Islestone module 6.3a;
 * Islestone's ADR 0003): hand an item to an agent, answer it, stop it, take it
 * off the item. The agent's own side is `./delegated-work.ts`.
 *
 * The rules, held here and by the database together:
 *
 *   - the assignee stays a person and answers for the work. Handing over an item
 *     nobody is assigned to makes the person its assignee first; an item whose
 *     assignee is taken away loses its delegate in the same statement;
 *   - only a signed-in person hands work to an agent (`pm_work_items.delegate`),
 *     never an API key, an agent or an automation. The item's assignee may also
 *     answer and stop an agent another person put on it;
 *   - one live session per item. Handing it to another agent ends the first
 *     one's session; the same agent is answered, not started twice;
 *   - an agent is offered only while it could work: active, not stopped, granted
 *     the three session tools and holding a key that reads work items.
 *
 * What a person writes to an agent, and what it writes back, is in the session
 * alone, encrypted: an audit entry carries ids and closed codes, and a bell
 * (`./bells.ts`) that there is something to read, never what.
 */
import { isClosedCategory } from '@/app-layer/domain/pm/workflow-state';
import { logEvent } from '@/app-layer/events/audit';
import { assertActingAsPerson } from '@/app-layer/policies/person-only.policies';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanDelegateWorkItems, assertCanReadWorkItems, mayAssignWorkItems, mayCommentOnWorkItems, mayDelegateWorkItems } from '@/app-layer/policies/pm/work-item';
import { DelegateRepository, type DelegateEntryRow, type DelegateSessionRow } from '@/app-layer/repositories/pm/DelegateRepository';
import { WorkItemRepository, type WorkItemGateRow } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import { listModuleAgentsWithKey, readModuleAgents, type ModuleAgent } from '@/app-layer/usecases/module-agents';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import {
    DELEGATE_KEY_SCOPE,
    DELEGATE_LIMITS,
    DELEGATE_TOOL_NAMES,
    type DelegateEndReason,
    type DelegateEntryDto,
    type DelegateOption,
    type DelegateSessionDto,
    type WorkItemDelegateDto,
} from '@/lib/pm/delegate/types';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { ringDelegateEnded, ringDelegateStarted } from './bells';
import { refusePm } from './policy';
import { assignLockedItem } from './work-item';
import { keyOf, loadVisibleItem, loadWritableItem, throwWriteConflict } from './work-item-shared';

const WORKS_WITH = { toolNames: DELEGATE_TOOL_NAMES, keyScope: DELEGATE_KEY_SCOPE };

/** Whether the person may answer and stop the item's agent: whoever may delegate, and the item's assignee. */
function maySteer(ctx: RequestContext, item: Pick<WorkItemGateRow, 'assigneeId'>): boolean {
    return mayDelegateWorkItems(ctx) || (item.assigneeId === ctx.userId && mayCommentOnWorkItems(ctx));
}

function toEntryDto(e: DelegateEntryRow): DelegateEntryDto {
    return { id: e.id, seq: e.seq, kind: e.kind, authorUserId: e.authorUserId, text: e.entryText, proposalId: e.proposalId, createdAt: e.createdAt };
}

export function toSessionDto(s: DelegateSessionRow, agents: ReadonlyMap<string, ModuleAgent>, entries: readonly DelegateEntryRow[]): DelegateSessionDto {
    return {
        id: s.id,
        agent: { id: s.agentId, name: agents.get(s.agentId)?.name ?? null },
        status: s.status,
        startedByUserId: s.startedByUserId,
        createdAt: s.createdAt,
        pickedUpAt: s.pickedUpAt,
        lastSignAt: s.lastSignAt,
        endedAt: s.endedAt,
        endReason: s.endReason as DelegateEndReason | null,
        endedByUserId: s.endedByUserId,
        entries: entries.map(toEntryDto),
        earlierEntries: Math.max(0, s.lastSeq - entries.length),
    };
}

async function readDelegate(db: PrismaTx, ctx: RequestContext, item: Pick<WorkItemGateRow, 'id' | 'assigneeId' | 'delegateAgentId' | 'project'>): Promise<WorkItemDelegateDto> {
    const sessions = await DelegateRepository.listOfItem(db, ctx, item.id, DELEGATE_LIMITS.sessionsShown);
    const [entries, agents] = await Promise.all([
        DelegateRepository.entriesOf(db, ctx, sessions, DELEGATE_LIMITS.entriesShown),
        readModuleAgents(db, ctx, [...sessions.map((s) => s.agentId), ...(item.delegateAgentId ? [item.delegateAgentId] : [])]),
    ]);
    const agent = item.delegateAgentId ? agents.get(item.delegateAgentId) : undefined;
    const open = item.project.archivedAt === null;
    return {
        delegate: item.delegateAgentId ? { id: item.delegateAgentId, name: agent?.name ?? null, ready: agent?.standing === 'READY' } : null,
        sessions: sessions.map((s) => toSessionDto(s, agents, entries.get(s.id) ?? [])),
        affordances: { delegate: open && mayDelegateWorkItems(ctx), steer: open && maySteer(ctx, item) },
    };
}

/** The item's delegate and its agent sessions, for whoever may read the item. */
export async function getWorkItemDelegate(ctx: RequestContext, workItemId: string): Promise<WorkItemDelegateDto> {
    await assertCanReadWorkItems(ctx, workItemId);
    return runInPmReadContext(ctx, async (db) => readDelegate(db, ctx, await loadVisibleItem(db, ctx, await visibleProjects(ctx, db), workItemId)));
}

/** The agents an item can be handed to now, by name. */
export async function listDelegateOptions(ctx: RequestContext): Promise<DelegateOption[]> {
    await assertCanDelegateWorkItems(ctx);
    return runInPmReadContext(ctx, async (db) =>
        (await listModuleAgentsWithKey(db, ctx, WORKS_WITH)).map(({ id, name, ownerUserId }) => ({ id, name, ownerUserId })),
    );
}

/** What a person wrote to an agent, as plain text; empty is null. */
function cleanPrompt(text: string | null | undefined): string | null {
    const clean = sanitizePlainText(text).trim();
    if (clean.length > DELEGATE_LIMITS.entryText) {
        throw badRequest(`A message to an agent holds at most ${DELEGATE_LIMITS.entryText} characters.`, { reason: 'DELEGATE_TEXT_TOO_LONG', max: DELEGATE_LIMITS.entryText });
    }
    return clean === '' ? null : clean;
}

const closedItem = () => new ConflictError('A closed work item is not handed to an agent. Reopen it first.', { reason: 'DELEGATE_ITEM_CLOSED' });
const nothingLive = () => new ConflictError('No agent is working on this item now.', { reason: 'DELEGATE_NOT_WORKING' });

/**
 * Hand an item to an agent, with what the person asks of it. The person whose
 * authority the agent works under is the one who hands it over; the item's
 * assignee, when that is somebody else, keeps answering for the item and may
 * stop the agent at once (Islestone's ADR 0003, decision 8).
 */
export async function delegateWorkItem(ctx: RequestContext, workItemId: string, input: { agentId: string; text?: string | null }, expectedVersion?: number): Promise<WorkItemDelegateDto> {
    await assertCanDelegateWorkItems(ctx, workItemId);
    assertActingAsPerson(ctx, 'Handing a work item to an agent');
    const text = cleanPrompt(input.text);
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        await loadWritableItem(db, ctx, v, workItemId);
        await WorkItemRepository.lockForWrite(db, ctx, [workItemId]);
        let item = await loadWritableItem(db, ctx, v, workItemId);
        if (isClosedCategory(item.stateCategory)) throw closedItem();

        const [agent] = await listModuleAgentsWithKey(db, ctx, WORKS_WITH, input.agentId);
        if (!agent) {
            throw new ConflictError('This agent cannot be handed work now. It must be active, hold a key that reads work items and be granted the tools of an agent session.', {
                reason: 'DELEGATE_NOT_AVAILABLE',
            });
        }
        const live = await DelegateRepository.liveOfItem(db, ctx, workItemId);
        if (live?.agentId === agent.id) {
            throw new ConflictError('This agent works on this item already. Write to it instead.', { reason: 'ALREADY_DELEGATED', sessionId: live.id });
        }

        let checked = expectedVersion;
        if (item.assigneeId === null) {
            if (!mayAssignWorkItems(ctx)) {
                throw new ConflictError('Nobody is assigned to this item. An agent works beside the person who answers for the item, so assign somebody first.', {
                    reason: 'DELEGATE_NEEDS_ASSIGNEE',
                });
            }
            await assignLockedItem(db, ctx, v, item, ctx.userId, checked);
            checked = undefined;
            item = await loadWritableItem(db, ctx, v, workItemId);
        }
        if (item.delegateAgentId !== agent.id) {
            const count = await WorkItemRepository.updateVersioned(db, ctx, v, workItemId, checked, { delegateAgentId: agent.id });
            if (count === 0) await throwWriteConflict(db, ctx, v, workItemId);
        } else if (checked !== undefined && item.version !== checked) {
            // The same agent again changes nothing on the item, so no write asks for the version. The row is held.
            await throwWriteConflict(db, ctx, v, workItemId);
        }
        const session = await DelegateRepository.start(db, ctx, { workItemId, agentId: agent.id, invocation: 'DELEGATION' });
        if (text) await DelegateRepository.addEntry(db, ctx, session, { kind: 'PROMPT', text, authorUserId: ctx.userId });
        await logEvent(db, ctx, {
            action: 'WORK_ITEM_DELEGATED',
            entityType: 'WorkItem',
            entityId: workItemId,
            details: `Handed work item ${keyOf(item)} to an agent`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'updated', changedFields: ['delegateAgentId'] },
            metadata: { delegateAgentId: agent.id, fromDelegateAgentId: item.delegateAgentId, delegateSessionId: session.id },
        });
        ringDelegateStarted(db, ctx, session);
        return readDelegate(db, ctx, await loadWritableItem(db, ctx, v, workItemId));
    });
}

/** The item for a person who may answer or stop its agent, or the refusal. */
async function steeredItem(db: PrismaTx, ctx: RequestContext, workItemId: string): Promise<WorkItemGateRow> {
    const item = await loadWritableItem(db, ctx, await visibleProjects(ctx, db), workItemId);
    if (!maySteer(ctx, item)) {
        return refusePm(ctx, 'WorkItem', workItemId, 'PM_WORK_ITEMS_DELEGATE_REQUIRED', "Only the item's assignee, or a person who may hand work to agents, writes to its agent or stops it.");
    }
    return item;
}

/** Write to the agent at work: an answer to its question, or a further word. */
export async function promptDelegate(ctx: RequestContext, workItemId: string, input: { text: string }): Promise<WorkItemDelegateDto> {
    await assertCanReadWorkItems(ctx, workItemId);
    assertActingAsPerson(ctx, 'Writing to an agent on a work item');
    const text = cleanPrompt(input.text);
    if (!text) throw badRequest('A message to an agent needs some text.', { reason: 'DELEGATE_TEXT_EMPTY' });
    return runInPmContext(ctx, async (db) => {
        const item = await steeredItem(db, ctx, workItemId);
        const live = await DelegateRepository.liveOfItem(db, ctx, workItemId);
        if (!live) throw nothingLive();
        if (live.lastSeq >= DELEGATE_LIMITS.entries) {
            throw new ConflictError('This agent session holds as many entries as it may. Stop it and hand the item over again.', { reason: 'DELEGATE_SESSION_FULL' });
        }
        if (!(await DelegateRepository.addPrompt(db, ctx, live, { text, authorUserId: ctx.userId }))) throw nothingLive();
        return readDelegate(db, ctx, item);
    });
}

async function auditEnded(db: PrismaTx, ctx: RequestContext, item: WorkItemGateRow, live: DelegateSessionRow | null, changedFields: string[]) {
    await logEvent(db, ctx, {
        action: 'WORK_ITEM_DELEGATE_STOPPED',
        entityType: 'WorkItem',
        entityId: item.id,
        details: `Stopped the agent on work item ${keyOf(item)}`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'updated', changedFields },
        metadata: { delegateAgentId: item.delegateAgentId, delegateSessionId: live?.id ?? null },
    });
}

/** Stop the agent at work. It stays the item's delegate, so it can be handed the item again. */
export async function stopDelegate(ctx: RequestContext, workItemId: string): Promise<WorkItemDelegateDto> {
    await assertCanReadWorkItems(ctx, workItemId);
    assertActingAsPerson(ctx, 'Stopping an agent on a work item');
    return runInPmContext(ctx, async (db) => {
        const item = await steeredItem(db, ctx, workItemId);
        const live = await DelegateRepository.liveOfItem(db, ctx, workItemId);
        if (!live) throw nothingLive();
        if (!(await DelegateRepository.end(db, ctx, live, { status: 'COMPLETE', endReason: 'ENDED_BY_PERSON', endedByUserId: ctx.userId }, new Date()))) throw nothingLive();
        await auditEnded(db, ctx, item, live, ['delegateSession']);
        ringDelegateEnded(db, ctx, live, 'ENDED_BY_PERSON');
        return readDelegate(db, ctx, item);
    });
}

/** Take the agent off the item, stopping it when it is at work. */
export async function removeDelegate(ctx: RequestContext, workItemId: string, expectedVersion?: number): Promise<WorkItemDelegateDto> {
    await assertCanReadWorkItems(ctx, workItemId);
    assertActingAsPerson(ctx, 'Taking an agent off a work item');
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        await steeredItem(db, ctx, workItemId);
        await WorkItemRepository.lockForWrite(db, ctx, [workItemId]);
        const item = await loadWritableItem(db, ctx, v, workItemId);
        if (item.delegateAgentId === null) return readDelegate(db, ctx, item);
        // Ended as this person's act first: the item's trigger knows no person.
        const live = await DelegateRepository.liveOfItem(db, ctx, workItemId);
        if (live && (await DelegateRepository.end(db, ctx, live, { status: 'COMPLETE', endReason: 'ENDED_BY_PERSON', endedByUserId: ctx.userId }, new Date()))) {
            ringDelegateEnded(db, ctx, live, 'ENDED_BY_PERSON');
        }
        const count = await WorkItemRepository.updateVersioned(db, ctx, v, workItemId, expectedVersion, { delegateAgentId: null });
        if (count === 0) await throwWriteConflict(db, ctx, v, workItemId);
        await auditEnded(db, ctx, item, live, ['delegateAgentId']);
        return readDelegate(db, ctx, await loadWritableItem(db, ctx, v, workItemId));
    });
}

/**
 * End the sessions a person started, as they leave the workspace (the
 * member-removal hook, in Platform's transaction). The items keep their
 * delegates: another person may hand them over again.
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
