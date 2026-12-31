/**
 * What an agent may write by itself in the module, with nobody deciding
 * (Islestone module 6.3e; Islestone's ADR 0003, sections 4 and 8). The module's
 * half of the rule. The Platform's is the Owner's switch, the approval ladder,
 * the guard and the person's keys (`usecases/agent-proposal-automatic.ts`).
 *
 * An agent does so only as an extension of the person who answers for the work:
 *
 *   - on the item of its own live session, or on a new item beneath it;
 *   - in the work of that session: its own run where it runs here, no run at all
 *     where it works through its own key;
 *   - where a person started the session, by handing the item over or by a
 *     mention, and is the item's assignee now. One a rule started, or somebody
 *     who is not its assignee, proposes;
 *   - while nobody but them has written to it there. Somebody else's order would
 *     otherwise be carried out with the assignee's rights, and be said to be theirs;
 *   - never on an item whose first words came from outside (owner decision 858):
 *     see `WorkItem.fromOutside`. Whoever wrote those may change nothing here, so
 *     an order hidden in them would gain something.
 *
 * It is asked once before the write and once inside it, since an item may be
 * reassigned, closed or taken back at any moment.
 */
import { DelegateRepository, type DelegateSessionRow } from '@/app-layer/repositories/pm/DelegateRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError } from '@/lib/errors/types';
import type { ModuleProposer } from '@/lib/modules/agent-proposal-types';
import type { ProposalSubject } from '@/lib/modules/pm/agent-proposals';
import { runInPmReadContext } from '@/lib/pm/db-context';

/** 409: the agent may no longer make this by itself. Told to nobody: the proposal waits for a person instead. */
export const PM_NOT_AUTOMATIC = 'PM_NOT_AUTOMATIC' as const;

export const notAutomatic = () => new ConflictError('The agent may no longer make this change by itself.', { reason: PM_NOT_AUTOMATIC });

/** A person asked the agent, in the app: the item was handed over, or the agent named in a comment. */
const ASKED_BY_A_PERSON: ReadonlySet<DelegateSessionRow['invocation']> = new Set<DelegateSessionRow['invocation']>(['DELEGATION', 'MENTION']);

interface Standing {
    /** The item's assignee, who asked the agent. */
    userId: string;
    /** When they did. */
    since: Date;
}

/**
 * Whether this was done in the session's own work: in the run it waits on where
 * its agent runs here, in no run at all where the agent works through its own key.
 */
export function inItsWork(session: Pick<DelegateSessionRow, 'agentId' | 'runsHere' | 'runRequestId'>, by: ModuleProposer): boolean {
    if (session.agentId !== by.agentId || session.runsHere !== (by.runRequestId !== null)) return false;
    return !session.runsHere || session.runRequestId === by.runRequestId;
}

async function standingOn(db: PrismaTx, ctx: RequestContext, workItemId: string, by: ModuleProposer): Promise<Standing | null> {
    const session = await DelegateRepository.liveOfItem(db, ctx, workItemId);
    if (!session || !inItsWork(session, by) || !ASKED_BY_A_PERSON.has(session.invocation)) return null;
    const [item] = await WorkItemRepository.listForFanOut(db, ctx, [workItemId]);
    if (!item || item.fromOutside || item.assigneeId !== session.startedByUserId) return null;
    if (await DelegateRepository.othersWrote(db, ctx, session.id, session.startedByUserId)) return null;
    return { userId: session.startedByUserId, since: session.createdAt };
}

/** The item a write stands on: the one it is about, or the one a new item would stand beneath. */
export const itemOf = (subject: ProposalSubject): string | null => ('workItemId' in subject ? subject.workItemId : subject.parentId);

/** For whom the agent may make this by itself now, and since when it has worked for them; null where a person has to decide. */
export async function automaticStanding(ctx: RequestContext, subject: ProposalSubject, by: ModuleProposer): Promise<Standing | null> {
    const workItemId = itemOf(subject);
    return workItemId === null ? null : runInPmReadContext(ctx, (db) => standingOn(db, ctx, workItemId, by));
}

/**
 * The same, inside the write and before it, as the person it is made for: refused
 * where it no longer stands. `hold` takes the item's row first, for a write that
 * does not carry the item's version, so nobody reassigns it before the commit.
 */
export async function assertStillAutomatic(db: PrismaTx, ctx: RequestContext, workItemId: string | null, by: ModuleProposer, { hold = false }: { hold?: boolean } = {}): Promise<void> {
    if (workItemId !== null) {
        if (hold) await WorkItemRepository.lockForWrite(db, ctx, [workItemId]);
        if ((await standingOn(db, ctx, workItemId, by))?.userId === ctx.userId) return;
    }
    throw notAutomatic();
}
