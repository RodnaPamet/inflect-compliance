/**
 * MODULE GUEST INVITATIONS (Islestone module 8.4g).
 *
 * The invitation of a guest is Platform's, like every other: its link, its end, the
 * address it is bound to and the one use of it (`usecases/tenant-invites.ts`). What it
 * opens is the module's: a project, at a level, by somebody who may still let people in.
 * So the redemption asks the module's declared hook (`src/lib/modules/pm/guest-invites.ts`,
 * a seam in `eslint-rules/module-boundaries.js`), and an invitation whose hook opens
 * nothing makes nobody a member.
 *
 * One module has guests, so this is no registry over all of them: `Role.PROJECT_GUEST` is
 * a guest of the Islestone module and of nothing else. The hook is loaded when a guest's
 * invitation is read, because its callers are the sign-in path, which must not load a
 * module's code for everybody. Server-only.
 */
import type { PrismaTx } from '@/lib/db-context';

/** The invitation, by its ids: the module asks what it offers itself. */
export interface GuestInvitation {
    readonly id: string;
    readonly tenantId: string;
}

/** What an accepted invitation opened, and what is left for after the commit. */
export interface GuestSettled {
    readonly projectIds: readonly string[];
    readonly afterCommit: () => Promise<void>;
}

export interface GuestInviteHook {
    /** The names of the projects it would open now; none, when it opens nothing. Reads only. */
    opens(invite: GuestInvitation): Promise<readonly string[]>;
    /** Take turns with whoever else changes who is a guest of the workspace: first in the redemption's transaction, before the membership is touched. */
    hold(db: PrismaTx, tenantId: string): Promise<void>;
    /**
     * In the redemption's transaction, once the person's membership stands as
     * PROJECT_GUEST: give them the projects it still opens. With none, the redemption
     * is refused and the membership is not made.
     */
    settle(db: PrismaTx, invite: GuestInvitation, userId: string): Promise<GuestSettled>;
    /** How many projects each of these guests is in, for the Members page. Somebody it does not name is in none it can tell of. */
    places(tenantId: string, userIds: readonly string[]): Promise<ReadonlyMap<string, number>>;
    /** The name of the firm each of these people is from, members and guests alike, for the same page (8.4h). Somebody it does not name is from none. */
    firms(tenantId: string, userIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
}

/** For an invitation that is not a guest's. */
export const NOTHING_OPENED: GuestSettled = { projectIds: [], afterCommit: async () => undefined };

export const loadGuestInvites = async (): Promise<GuestInviteHook> => (await import('./pm/guest-invites')).pmGuestInviteHook;
