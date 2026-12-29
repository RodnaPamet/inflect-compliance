/**
 * Whether a workspace has guests, and the projects its waiting invitations open
 * (Islestone module 8.4g). A guest's place in a project is a `ProjectMember`, which
 * `ProjectAccessRepository` alone reads and writes; the invitation is Platform's row,
 * which `usecases/tenant-invites.ts` alone writes.
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { isPmGuestLevel, type PmGuestLevel } from '@/lib/modules/pm/contract/guest-routes';
import { knownGuestLevels } from '@/lib/pm/guests/config';

type Tenant = Pick<RequestContext, 'tenantId'>;

export interface GuestSettingsRow {
    readonly guestsOn: boolean;
    readonly levels: PmGuestLevel[];
    readonly version: number;
}

/** One project of a waiting invitation. */
export interface OfferedPlace {
    readonly inviteId: string;
    readonly projectId: string;
    readonly level: PmGuestLevel;
    /** Who offered it: asked again when the invitation is accepted. */
    readonly addedById: string;
    /** The firm they were said to be from (8.4h). */
    readonly firmId: string | null;
}

export interface WaitingInvite extends OfferedPlace {
    readonly email: string;
    readonly expiresAt: Date;
}

/** An invitation that can still be accepted, and is a guest's. */
const waiting = (now: Date) => ({ role: { equals: 'PROJECT_GUEST' as const }, acceptedAt: null, revokedAt: null, expiresAt: { gt: now } });

/** A list of what waits is never longer than the guests a workspace may have. */
const WAITING_TAKE = 1_000;

export class GuestRepository {
    /** Null: the workspace has never turned guests on. */
    static async settings(db: PrismaTx, ctx: Tenant): Promise<GuestSettingsRow | null> {
        const row = await db.tenantGuestSettings.findUnique({ where: { tenantId: ctx.tenantId }, select: { guestsOn: true, levels: true, version: true } });
        return row && { ...row, levels: knownGuestLevels(row.levels) };
    }

    /** The settings, held until the transaction ends: whoever turns guests off meanwhile waits, and then ends what was begun here with the rest. */
    static async holdSettings(db: PrismaTx, ctx: Tenant): Promise<GuestSettingsRow | null> {
        await db.$executeRaw`SELECT 1 FROM "pm"."TenantGuestSettings" WHERE "tenantId" = ${ctx.tenantId} FOR SHARE`;
        return GuestRepository.settings(db, ctx);
    }

    /** Write the settings over the version that was read; 0: there were none. How many rows it wrote, none when somebody was faster. */
    static async saveSettings(db: PrismaTx, ctx: Tenant, version: number, { guestsOn, levels }: { guestsOn: boolean; levels: readonly PmGuestLevel[] }): Promise<number> {
        if (version === 0) return (await db.tenantGuestSettings.createMany({ data: [{ tenantId: ctx.tenantId, guestsOn, levels: [...levels] }], skipDuplicates: true })).count;
        return (await db.tenantGuestSettings.updateMany({ where: { tenantId: ctx.tenantId, version }, data: { guestsOn, levels: [...levels], version: { increment: 1 } } })).count;
    }

    /** The invitations that wait for somebody and open this project, oldest first. */
    static async waitingIn(db: PrismaTx, ctx: Tenant, projectId: string, now: Date): Promise<WaitingInvite[]> {
        const rows = await db.projectGuestInvite.findMany({
            where: { tenantId: ctx.tenantId, projectId, invite: waiting(now) },
            orderBy: [{ createdAt: 'asc' }, { inviteId: 'asc' }],
            take: WAITING_TAKE,
            select: { inviteId: true, projectId: true, guestLevel: true, addedById: true, firmId: true, invite: { select: { email: true, expiresAt: true } } },
        });
        return rows.flatMap(({ guestLevel, invite, ...r }) => (isPmGuestLevel(guestLevel) ? [{ ...r, level: guestLevel, email: invite.email, expiresAt: invite.expiresAt }] : []));
    }

    /** What an invitation offers, in the order it was offered, whatever became of it: whoever asks has read the invitation. */
    static async offeredBy(db: PrismaTx, ctx: Tenant, inviteId: string): Promise<OfferedPlace[]> {
        const rows = await db.projectGuestInvite.findMany({ where: { tenantId: ctx.tenantId, inviteId }, orderBy: [{ createdAt: 'asc' }, { projectId: 'asc' }], take: WAITING_TAKE, select: { inviteId: true, projectId: true, guestLevel: true, addedById: true, firmId: true } });
        return rows.flatMap(({ guestLevel, ...r }) => (isPmGuestLevel(guestLevel) ? [{ ...r, level: guestLevel }] : []));
    }

    /** Offer a project in an invitation, in place of what it offered there. */
    static async offer(db: PrismaTx, ctx: Tenant, { inviteId, projectId, level: guestLevel, addedById, firmId }: OfferedPlace): Promise<void> {
        await GuestRepository.withdraw(db, ctx, inviteId, projectId);
        await db.projectGuestInvite.create({ data: { tenantId: ctx.tenantId, inviteId, projectId, guestLevel, addedById, firmId } });
    }

    /** Take one project out of an invitation, or all of them. How many. */
    static async withdraw(db: PrismaTx, ctx: Tenant, inviteId: string, projectId?: string): Promise<number> {
        return (await db.projectGuestInvite.deleteMany({ where: { tenantId: ctx.tenantId, inviteId, ...(projectId ? { projectId } : {}) } })).count;
    }
}
