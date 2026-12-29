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

import { askCleanupIfClosed, outsidersAmong } from './project-outsiders';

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
 * projects everybody sees, in a workspace with no guest, nothing is asked, and nothing
 * more is read. A guest (8.4g) sees an open project only when they are in it, so what
 * moves between two open ones may come before the eyes of another company, or leave them.
 */
export async function askWhoSees(db: PrismaTx, ctx: RequestContext, { from, to }: Crossing, confirmed: boolean | undefined, held: () => Promise<ReadonlyArray<{ as: HeldAs; userId: string; count?: number }>>): Promise<void> {
    if (confirmed || from === to) return;
    const guests = await PmMemberRepository.guests(db, ctx);
    if (guests.length === 0 && (await isOpenProject(db, ctx.tenantId, from)) && (await isOpenProject(db, ctx.tenantId, to))) return;
    // A guest who gave no name is counted and not named: their address is for whoever may invite.
    const everybody = [
        ...(await PmMemberRepository.roster(db, ctx, null)).map(({ user, role }) => ({ userId: user.id, role, called: user.name ?? user.email })),
        ...guests.map(({ userId, role, name }) => ({ userId, role, called: name })),
    ];
    const before = await peopleWhoSee(db, ctx.tenantId, from, everybody);
    const after = await peopleWhoSee(db, ctx.tenantId, to, everybody);
    const losing = everybody.filter((v) => before.has(v.userId) && !after.has(v.userId));
    const gaining = everybody.filter((v) => after.has(v.userId) && !before.has(v.userId));
    const guestsOf = (people: typeof everybody) => people.filter((v) => v.role === 'GUEST').length;
    const named = to === null ? [] : await held();
    const outsiders = to === null ? new Set<string>() : await outsidersAmong(db, ctx, to, named.map((h) => h.userId));
    const theirs = named.filter((h) => outsiders.has(h.userId));
    // The same people see both, and nobody else is named on it: there is nothing to say.
    if (losing.length === 0 && gaining.length === 0 && theirs.length === 0) return;
    const details: MoveChangesSight = {
        reason: 'MOVE_CHANGES_WHO_SEES',
        losing: { count: losing.length, names: losing.flatMap((v) => v.called ?? []).slice(0, ENDS_SHOWN) },
        gaining: gaining.length,
        guests: { losing: guestsOf(losing), gaining: guestsOf(gaining) },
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
    if (to !== null) await askCleanupIfClosed(db, ctx, to);
}
