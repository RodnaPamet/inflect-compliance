/**
 * Asking an agent about a work item, however it is asked (Islestone module 6.3;
 * Islestone's ADR 0003, section 7): a person hands the item over
 * (`./delegate.ts`), names the agent in a comment (`./work-item-collab.ts`), or
 * a rule does it (`./automation-actions.ts`). One item, one agent at work: what
 * each way does while an agent holds the item is decided here and nowhere else.
 *
 *   - DELEGATION ends the session of another agent, and is refused for the one at
 *     work, which is written to instead;
 *   - MENTION is a further word to the agent at work, and is refused while
 *     another one holds the item;
 *   - AUTOMATION is refused while any agent holds the item, so a rule never
 *     takes one's work away and never writes into a session people are in.
 *
 * The caller has authorised the ask, holds the item's row (`lockForWrite`) and
 * calls {@link followAsk} after its commit. The agent works with the rights of
 * `asUserId`, read again whenever it starts.
 */
import { isClosedCategory } from '@/app-layer/domain/pm/workflow-state';
import { logEvent } from '@/app-layer/events/audit';
import type { ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { mayAssignWorkItems } from '@/app-layer/policies/pm/work-item';
import { DelegateRepository, type DelegateSessionRow } from '@/app-layer/repositories/pm/DelegateRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import { listModuleAgentsHere, listModuleAgentsWithKey, type ModuleAgent } from '@/app-layer/usecases/module-agents';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { DELEGATE_KEY_SCOPE, DELEGATE_LIMITS, DELEGATE_RUN_TOOL_NAMES, DELEGATE_TOOL_NAMES, type DelegateInvocationName } from '@/lib/pm/delegate/types';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { ringDelegateStarted } from './bells';
import { askDelegateRun, startDelegateRun, stopEndedRuns, type AskedRun } from './delegate-runs';
import { assignLockedItem } from './work-item';
import { keyOf, loadWritableItem, throwWriteConflict } from './work-item-shared';

const WORKS_WITH = { toolNames: DELEGATE_TOOL_NAMES, keyScope: DELEGATE_KEY_SCOPE };
const RUNS_WITH = { toolNames: DELEGATE_RUN_TOOL_NAMES };

/** The agents that can take work now, by name, or the one asked for: those that run here, and those with a key of their own that do not. */
export async function agentsToHand(db: PrismaTx, ctx: RequestContext, only?: string): Promise<Array<ModuleAgent & { runsHere: boolean }>> {
    const here = await listModuleAgentsHere(db, ctx, RUNS_WITH, only);
    const elsewhere = (await listModuleAgentsWithKey(db, ctx, WORKS_WITH, only)).filter((a) => !here.some((h) => h.id === a.id));
    return [...here.map((a) => ({ ...a, runsHere: true })), ...elsewhere.map((a) => ({ ...a, runsHere: false }))].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/** A message is refused, never cut: `max` is an entry's, and less for an agent that runs here, whose run it must fit whole. */
export function assertFits(text: string | null, max: number): void {
    if (text && text.length > max) throw badRequest(`A message to an agent holds at most ${max} characters.`, { reason: 'DELEGATE_TEXT_TOO_LONG', max });
}

/** What was written to an agent, as plain text; empty is null. */
export function cleanPrompt(text: string | null | undefined): string | null {
    const clean = sanitizePlainText(text).trim();
    assertFits(clean, DELEGATE_LIMITS.entryText);
    return clean === '' ? null : clean;
}

export const nothingLive = () => new ConflictError('No agent is working on this item now.', { reason: 'DELEGATE_NOT_WORKING' });

/**
 * A further word to the agent at work, in the caller's transaction: its entry,
 * and the run it starts where the agent runs here and none is under way.
 */
export async function writeToAgentInTx(db: PrismaTx, ctx: RequestContext, live: DelegateSessionRow, said: { text: string; authorUserId: string; commentId?: string }): Promise<AskedRun | null> {
    if (live.runsHere) assertFits(said.text, DELEGATE_LIMITS.runPrompt);
    if (live.lastSeq >= DELEGATE_LIMITS.entries) {
        throw new ConflictError('This agent session holds as many entries as it may. Stop it and hand the item over again.', { reason: 'DELEGATE_SESSION_FULL' });
    }
    const entry = await DelegateRepository.addPrompt(db, ctx, live, said);
    if (!entry) throw nothingLive();
    return live.runsHere ? askDelegateRun(db, ctx, live, entry.seq) : null;
}

export interface AgentAsk {
    agentId: string;
    /** What the agent should do, through {@link cleanPrompt}. */
    text: string | null;
    invocation: DelegateInvocationName;
    /** Whoever the agent works for: the caller, or for a rule the person it asks as. */
    asUserId: string;
    /** The comment that names the agent, for MENTION. */
    commentId?: string;
    /** The rule that asks, for AUTOMATION. */
    ruleId?: string;
    /** The item's version the person saw, for DELEGATION. */
    expectedVersion?: number;
}

/** What an ask came to, and what is left to do once it is committed. */
export interface AgentAsked {
    sessionId: string;
    /** Whether it went to the session at work, and started none. */
    joined: boolean;
    asked: AskedRun | null;
    /** The session of another agent this one ended, whose run is to be stopped. */
    replaced: string | null;
}

/** Ask an agent about an item whose row the caller holds, in the caller's transaction. */
export async function askAgentInTx(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, workItemId: string, ask: AgentAsk): Promise<AgentAsked> {
    const { agentId, text, invocation, asUserId, commentId, ruleId } = ask;
    let item = await loadWritableItem(db, ctx, v, workItemId);
    if (isClosedCategory(item.stateCategory)) {
        throw new ConflictError('A closed work item is not handed to an agent. Reopen it first.', { reason: 'DELEGATE_ITEM_CLOSED' });
    }
    const live = await DelegateRepository.liveOfItem(db, ctx, workItemId);
    if (live && invocation === 'AUTOMATION') {
        throw new ConflictError('An agent is working on this item.', { reason: 'DELEGATE_AT_WORK', sessionId: live.id });
    }
    if (live && invocation === 'MENTION') {
        if (live.agentId !== agentId) {
            throw new ConflictError('Another agent is working on this item. Stop it first, or take the agent out of your comment.', { reason: 'DELEGATE_HELD', sessionId: live.id });
        }
        if (!text) throw badRequest('A message to an agent needs some text.', { reason: 'DELEGATE_TEXT_EMPTY' });
        return { sessionId: live.id, joined: true, asked: await writeToAgentInTx(db, ctx, live, { text, authorUserId: asUserId, commentId }), replaced: null };
    }

    const [agent] = await agentsToHand(db, ctx, agentId);
    if (!agent) {
        throw new ConflictError('This agent cannot be handed work now. It must be active and able to read work items, either with an approved version that work items may start or with a key of its own and the tools of an agent session.', {
            reason: 'DELEGATE_NOT_AVAILABLE',
        });
    }
    if (agent.runsHere) assertFits(text, DELEGATE_LIMITS.runPrompt);
    if (live?.agentId === agent.id) {
        throw new ConflictError('This agent works on this item already. Write to it instead.', { reason: 'ALREADY_DELEGATED', sessionId: live.id });
    }

    let checked = ask.expectedVersion;
    if (item.assigneeId === null) {
        // A person takes the item on by asking; a rule makes nobody answer for one.
        if (invocation === 'AUTOMATION' || !mayAssignWorkItems(ctx)) {
            throw new ConflictError('Nobody is assigned to this item. An agent works beside the person who answers for the item, so assign somebody first.', {
                reason: 'DELEGATE_NEEDS_ASSIGNEE',
            });
        }
        await assignLockedItem(db, ctx, v, item, asUserId, checked);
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
    const session = await DelegateRepository.start(db, ctx, { workItemId, agentId: agent.id, invocation, startedByUserId: asUserId, startedByRuleId: ruleId ?? null, runsHere: agent.runsHere });
    const entry = text ? await DelegateRepository.addEntry(db, ctx, session, { kind: 'PROMPT', text, authorUserId: asUserId, commentId }) : null;
    const asked = agent.runsHere ? await askDelegateRun(db, ctx, session, entry?.seq ?? 0) : null;
    const itemKey = keyOf(item);
    await logEvent(db, ctx, {
        action: 'WORK_ITEM_DELEGATED',
        entityType: 'WorkItem',
        entityId: workItemId,
        details: `Handed work item ${itemKey} to an agent`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'updated', changedFields: ['delegateAgentId'] },
        metadata: {
            delegateAgentId: agent.id,
            fromDelegateAgentId: item.delegateAgentId,
            delegateSessionId: session.id,
            ...(invocation === 'DELEGATION' ? {} : { invocation }),
            ...(asUserId === ctx.userId ? {} : { asUserId }),
        },
    });
    ringDelegateStarted(db, ctx, session);
    return { sessionId: session.id, joined: false, asked, replaced: live?.runsHere ? live.id : null };
}

/** What an ask leaves for after its commit: the run it replaced is stopped, and its own is started. Neither throws; the job does what an error left. */
export async function followAsk(ctx: RequestContext, { asked, replaced }: Pick<AgentAsked, 'asked' | 'replaced'>): Promise<void> {
    if (replaced) await stopEndedRuns(ctx, replaced);
    if (asked) await startDelegateRun(ctx, asked);
}
