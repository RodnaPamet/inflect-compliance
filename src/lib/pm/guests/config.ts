/**
 * Guests in numbers (Islestone module 8.4g; plan 4.4 of phase 8). Client-safe.
 *
 * What a guest costs is question 39 of the owner's list, built on its recommended
 * answer: no seat, and at most five guests to a paid seat. Its other half, that a guest
 * keeps no seat, is `seatHolderMembership` (`src/lib/server/module-grants.server.ts`).
 */
import { PM_GUEST_LEVELS, isPmGuestLevel, type PmGuestLevel } from '@/lib/modules/pm/contract/guest-routes';

/** Guests to one paid seat of the module. Asked only of an organization that buys it by the seat. */
export const GUESTS_PER_PAID_SEAT = 5;
/** The guests one workspace may have, waiting invitations among them, whatever it pays: a list a person can still read. */
export const GUESTS_PER_WORKSPACE = 200;
/** The guests one project may have, waiting invitations among them. */
export const GUESTS_PER_PROJECT = 50;
/** One guest's files take at most one part in so many of the workspace's file space, so no one of them can fill it. */
export const GUEST_FILE_SHARE = 10;

/** The bytes one guest may keep in a workspace whose files may take `workspaceBytes`. */
export const guestFileAllowance = (workspaceBytes: bigint): bigint => workspaceBytes / BigInt(GUEST_FILE_SHARE);

/** How many guests there may be, by the seats that are paid for; `null`: the module is not bought by the seat. */
export const guestAllowance = (seats: number | null): number => (seats === null ? GUESTS_PER_WORKSPACE : Math.min(GUESTS_PER_WORKSPACE, seats * GUESTS_PER_PAID_SEAT));

/** Of what is stored or sent, the levels this build knows, each once, from the least to the most. */
export const knownGuestLevels = (levels: readonly string[]): PmGuestLevel[] => PM_GUEST_LEVELS.filter((l) => isPmGuestLevel(l) && levels.includes(l));
