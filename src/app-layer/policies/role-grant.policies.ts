/**
 * Nobody hands out, to anyone including themselves, authority they do not hold.
 *
 * A built-in role is a grant like any other: a custom role may give an
 * administrator less than the built-in Admin has, and that administrator can
 * then hand out neither the full role nor anything that puts it back in force.
 * Every writer of a built-in role asks here before it writes, and so does every
 * path that clears a custom role, because a cleared membership falls back to
 * its built-in role (`permissionsForMembership`).
 * `tests/unit/built-in-role-grant-writers.test.ts` holds the list of writers.
 *
 * Two things decide what counts:
 *
 *   - **What the change ADDS.** A permission the person receiving it already
 *     has is not handed out, so a demotion, or clearing a custom role that gave
 *     more than the built-in role does, is never refused. `alreadyHeld` is that
 *     set; left out, the person starts with nothing.
 *   - **What the workspace has.** The caller's own set has a module's keys
 *     switched off where the workspace does not hold it (`withHeldModules`), and
 *     every built-in role carries them switched on. Both sides are read through
 *     the same mask, or an ordinary Admin could invite nobody in a workspace
 *     without the module.
 *
 * The OWNER-tier rules (`isOwnerManagedRole`, the last-OWNER guard) stay where
 * they are and are asked first, for the sentence they give.
 */
import type { Role } from '@prisma/client';

import { CUSTOM_ROLE_GRANT_EXCEEDS_HOLDER } from '@/lib/custom-role-grant-refusal';
import { forbidden } from '@/lib/errors/types';
import {
    getPermissionsForRole,
    permissionsExceeding,
    withHeldModules,
    type PermissionKey,
    type PermissionSet,
} from '@/lib/permissions';
import type { RequestContext } from '../types';

/** The caller's side of a grant: what they hold, and which modules the workspace has. */
type Grantor = Pick<RequestContext, 'appPermissions' | 'heldModules' | 'readOnlyModules'>;

/** The permissions giving somebody `granted` would add that `ctx` does not hold. Empty: the grant is theirs to make. */
export function grantBeyondHolder(
    ctx: Grantor,
    granted: PermissionSet,
    alreadyHeld?: PermissionSet,
): PermissionKey[] {
    const live = withHeldModules(granted, ctx.heldModules, ctx.readOnlyModules);
    const beyond = permissionsExceeding(live, ctx.appPermissions);
    if (beyond.length === 0 || !alreadyHeld) return beyond;
    const added = new Set(permissionsExceeding(live, alreadyHeld));
    return beyond.filter((key) => added.has(key));
}

/**
 * Refuse a grant that names `exceeded`, 403. The keys travel in `details` so a
 * page can name them by their labels rather than show the keys (#4467).
 */
export function refuseGrantBeyondHolder(exceeded: readonly PermissionKey[]): void {
    if (exceeded.length === 0) return;
    throw forbidden(`Cannot grant permissions you do not hold: ${exceeded.join(', ')}.`, {
        reason: CUSTOM_ROLE_GRANT_EXCEEDS_HOLDER,
        exceeded: [...exceeded],
    });
}

/** Refuse handing out `granted` when it adds a permission the caller does not hold. */
export function assertMayGrant(ctx: Grantor, granted: PermissionSet, alreadyHeld?: PermissionSet): void {
    refuseGrantBeyondHolder(grantBeyondHolder(ctx, granted, alreadyHeld));
}

/** Refuse putting a built-in role in force when it adds a permission the caller does not hold. */
export function assertMayGrantBuiltInRole(ctx: Grantor, role: Role, alreadyHeld?: PermissionSet): void {
    assertMayGrant(ctx, getPermissionsForRole(role), alreadyHeld);
}
