/**
 * Something moves between two projects that different people see (Islestone module 8.4d;
 * Islestone's roadmap 8.4, same licensor): a work item with all below it, a page with its
 * tree, a request waiting in an intake.
 *
 * Whoever moves it is told first who loses it and who gains it, and what is taken off
 * the people who lose it: a refusal with those numbers (`MOVE_CHANGES_WHO_SEES`), which
 * a page shows as a question and a program reads. The same move sent again with
 * `confirmWhoSees` goes through, and takes them off in its own transaction, so a moved
 * record never stands in its new project with a stranger's name on it.
 *
 * Every mover calls the same three, in this order: {@link holdBothEnds} before the first
 * row is locked, {@link askWhoSees} before the first is written, {@link settleArrival}
 * once they are. A new way to move something calls them too
 * (`tests/guards/pm-project-people.test.ts` holds the list of movers).
 */
import { isOpenProject, peopleWhoSee, visibleProjects, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectAccessRepository } from '@/app-layer/repositories/pm/ProjectAccessRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError } from '@/lib/errors/types';
import { ENDS_SHOWN, addedUp, type HeldAs, type MoveChangesSight } from '@/lib/pm/projects/access';

import { askCleanupIfPrivate, outsidersAmong } from './project-outsiders';

/** Where something stands and where it goes; null: the workspace's own pages, which everybody sees. */
export interface Crossing {
    from: string | null;
    to: string | null;
}

/**
 * Hold both projects against a change of who sees them, then read again what the mover
 * sees: a project they lost while this move waited is no longer theirs to move from or
 * into. The caller asks it for both ends.
 */
export async function holdBothEnds(db: PrismaTx, ctx: RequestContext, { from, to }: Crossing): Promise<ProjectVisibility> {
    await ProjectAccessRepository.holdForMove(db, ctx, [from, to]);
    return visibleProjects(ctx, db);
}

/**
 * Refuse a move that changes who sees what is moved, until whoever moves it says so.
 * `held` answers who is named how on it, of what the move leaves as it is. Between two
 * projects everybody sees, nothing is asked, and nothing more is read.
 */
export async function askWhoSees(db: PrismaTx, ctx: RequestContext, { from, to }: Crossing, confirmed: boolean | undefined, held: () => Promise<ReadonlyArray<{ as: HeldAs; userId: string; count?: number }>>): Promise<void> {
    if (confirmed || from === to) return;
    if ((await isOpenProject(db, ctx.tenantId, from)) && (await isOpenProject(db, ctx.tenantId, to))) return;
    const roster = await PmMemberRepository.roster(db, ctx, null);
    const everybody = roster.map(({ user, role }) => ({ userId: user.id, role }));
    const before = await peopleWhoSee(db, ctx.tenantId, from, everybody);
    const after = await peopleWhoSee(db, ctx.tenantId, to, everybody);
    const losing = roster.filter(({ user }) => before.has(user.id) && !after.has(user.id));
    const gaining = everybody.filter((v) => after.has(v.userId) && !before.has(v.userId)).length;
    const named = to === null ? [] : await held();
    const outsiders = to === null ? new Set<string>() : await outsidersAmong(db, ctx, to, named.map((h) => h.userId));
    const theirs = named.filter((h) => outsiders.has(h.userId));
    // The same people see both, and nobody else is named on it: there is nothing to say.
    if (losing.length === 0 && gaining === 0 && theirs.length === 0) return;
    const details: MoveChangesSight = {
        reason: 'MOVE_CHANGES_WHO_SEES',
        losing: { count: losing.length, names: losing.slice(0, ENDS_SHOWN).map(({ user }) => user.name ?? user.email) },
        gaining,
        held: addedUp(theirs),
    };
    throw new ConflictError('This move changes who can see it. Confirm it to go on.', { ...details });
}

/**
 * What was moved stands in its new project. Once this commits, the job finishes the bells
 * that speak of it to people who no longer see it, and takes off what was put on it by a
 * write that did not know of the move.
 */
export async function settleArrival(db: PrismaTx, ctx: RequestContext, to: string | null): Promise<void> {
    if (to !== null) await askCleanupIfPrivate(db, ctx, to);
}
