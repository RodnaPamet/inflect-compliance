/**
 * What a module that has guests may ask of Platform (Islestone module 8.4g), and all it
 * may: a grant of `eslint-rules/module-boundaries.js`, so that the rest of the
 * invitations and of the members stays out of a module's reach.
 *
 * The invitation and the membership of a guest are Platform's rows, written by the one
 * writer of each (`tenant-invites.ts`, `tenant-admin.ts`). Who may invite to a project,
 * and which project and level it is, are the module's, and it asks them first.
 */
import type { RequestContext } from '../types';
import type { PrismaTx } from '@/lib/db-context';
import { readGuestSeatTerms, type GuestTerms } from '@/lib/server/module-grants.server';

export { endGuestMembership } from './tenant-admin';
export {
    PROJECT_GUEST_IS_A_MEMBER,
    withdrawProjectGuestInviteInTx,
    writeProjectGuestInviteInTx,
    type GuestInviteWritten,
} from './tenant-invites';

export type { GuestTerms } from '@/lib/server/module-grants.server';

/** What the number of guests is limited by, read before the transaction that lets one in. */
export const readGuestTerms = (ctx: Pick<RequestContext, 'tenantId'>, now: Date = new Date()): Promise<GuestTerms> => readGuestSeatTerms(ctx.tenantId, now);

const waiting = (now: Date) => ({ acceptedAt: null, revokedAt: null, expiresAt: { gt: now } });
const GUEST = { equals: 'PROJECT_GUEST' as const };

/** The guests of this workspace, deactivated ones too, and the invitations of guests that wait. */
export async function countGuestsHere(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, now: Date = new Date()): Promise<number> {
    const here = await db.tenantMembership.count({ where: { tenantId: ctx.tenantId, role: GUEST } });
    return here + (await db.tenantInvite.count({ where: { tenantId: ctx.tenantId, role: GUEST, ...waiting(now) } }));
}
