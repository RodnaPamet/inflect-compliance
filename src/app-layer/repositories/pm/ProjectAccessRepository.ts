/**
 * Which projects of a workspace are private, and who is in them (Islestone
 * modules 8.4a and 8.4b; Islestone's roadmap 8.4, same licensor).
 *
 * THE ONE PLACE THAT ASKS. The policy (`policies/pm/project-visibility.ts`) turns
 * the answer into what a person sees, and every read, list of people and live
 * notice asks the policy. Nobody else reads `Project.isPrivate` or
 * `ProjectMember` to decide who sees what (`tests/guards/pm-project-people.test.ts`
 * holds that); `tests/integration/pm-project-canary.test.ts` holds that they all ask.
 *
 * Most workspaces have no private project, and nearly every read asks, so that
 * answer is one read of an empty index (`Project_private`). Its condition is
 * written as a literal, which a partial index needs, so the query is raw.
 *
 * AND THE ONE PLACE THAT WRITES (8.4d). `usecases/pm/project-access.ts` decides who
 * may and says so to the people; whoever makes a project private from its first moment
 * (`ProjectRepository.create`) writes the flag with the row. Each act on one project
 * holds its row (`hold`), so two people who change who sees it take turns and the
 * second reads what the first left. Whatever takes sight away also marks the project
 * (`askCleanup`): the mark is the job's work order, and stands until the job has read
 * that nobody who cannot see the project is named in it any more.
 */
import { Prisma } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import { onceInRead } from '@/lib/db/shared-read';
import type { RequestContext } from '@/app-layer/types';
import { isPmGuestLevel, type PmGuestLevel } from '@/lib/modules/pm/contract/guest-routes';
import { isPmGuestsOpen } from '@/lib/pm/guests/switch';
import { recordNotice } from '@/lib/pm/live/collector';

import { projectNotices } from './work-item-notices';

export interface ProjectAccess {
    /** The private projects, of the workspace or of those asked about. */
    readonly privateIds: readonly string[];
    /** Per private project, those of the people asked about who are in it. */
    readonly peopleIn: ReadonlyMap<string, ReadonlySet<string>>;
    /**
     * Every project of the workspace, in the order of their ids, archived and
     * deleted ones too (each read leaves those out itself); or the projects asked
     * about. Empty while none is private: nobody needs it then.
     */
    readonly allIds: readonly string[];
}

type Tenant = Pick<RequestContext, 'tenantId'>;

/** One guest's place in one project. */
export interface GuestPlace {
    readonly userId: string;
    readonly level: PmGuestLevel;
    readonly addedById: string;
    readonly createdAt: Date;
}

/** More than one project may hold (`PROJECT_PEOPLE_MAX`), so that a list is never cut in silence. */
const PEOPLE_TAKE = 1_000;

const NONE_PRIVATE: ProjectAccess = { privateIds: [], peopleIn: new Map(), allIds: [] };

export class ProjectAccessRepository {
    /**
     * The private projects of a workspace, and which of `userIds` are in them. With
     * `among`, of those projects alone: for what is about one record, which need not
     * read the workspace's projects.
     */
    static accessOf(db: PrismaTx, tenantId: string, userIds: readonly string[], among?: readonly string[]): Promise<ProjectAccess> {
        return onceInRead(db, JSON.stringify(['pm.project-access', tenantId, userIds, among ?? null]), () => ProjectAccessRepository.readAccess(db, tenantId, userIds, among));
    }

    private static async readAccess(db: PrismaTx, tenantId: string, userIds: readonly string[], among?: readonly string[]): Promise<ProjectAccess> {
        const asked = among === undefined ? Prisma.empty : Prisma.sql`AND p."id" = ANY(${[...among]}::text[])`;
        const closed = await db.$queryRaw<Array<{ id: string }>>`
            SELECT p."id" FROM "pm"."Project" p WHERE p."tenantId" = ${tenantId} AND p."isPrivate" ${asked}`;
        if (closed.length === 0) return NONE_PRIVATE;
        const privateIds = closed.map((p) => p.id);
        const inside = userIds.length === 0 ? [] : await db.$queryRaw<Array<{ projectId: string; userId: string }>>`
            SELECT m."projectId", m."userId"
              FROM "pm"."ProjectMember" m
              JOIN "pm"."Project" p ON p."id" = m."projectId" AND p."tenantId" = m."tenantId" AND p."isPrivate"
             WHERE m."tenantId" = ${tenantId} AND m."userId" = ANY(${[...new Set(userIds)]}::text[]) ${asked}`;
        const peopleIn = new Map<string, Set<string>>();
        for (const { projectId, userId } of inside) peopleIn.set(projectId, (peopleIn.get(projectId) ?? new Set()).add(userId));
        const allIds = among ?? (await db.$queryRaw<Array<{ id: string }>>`SELECT p."id" FROM "pm"."Project" p WHERE p."tenantId" = ${tenantId} ORDER BY p."id"`).map((p) => p.id);
        return { privateIds, peopleIn, allIds };
    }

    /**
     * Which projects name these people as guests, at one of these levels (8.4f);
     * private or not. With `among`, of those projects alone. Asked only when one of
     * them is a guest.
     *
     * AND WHETHER THE WORKSPACE HAS GUESTS AT ALL (8.4g): the deployment's switch and
     * the workspace's own are part of this one read, so while either is off a guest is
     * in no project, to themselves and to everybody who asks about them. A workspace
     * with no row has not turned them on.
     */
    static async guestsIn(db: PrismaTx, tenantId: string, userIds: readonly string[], levels: readonly PmGuestLevel[], among?: readonly string[]): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
        const projectsOf = new Map<string, Set<string>>();
        if (!isPmGuestsOpen()) return projectsOf;
        const asked = among === undefined ? Prisma.empty : Prisma.sql`AND m."projectId" = ANY(${[...among]}::text[])`;
        const rows = await db.$queryRaw<Array<{ projectId: string; userId: string }>>`
            SELECT m."projectId", m."userId"
              FROM "pm"."ProjectMember" m
              JOIN "pm"."TenantGuestSettings" s ON s."tenantId" = m."tenantId" AND s."guestsOn"
             WHERE m."tenantId" = ${tenantId} AND m."userId" = ANY(${[...new Set(userIds)]}::text[]) AND m."guestLevel" = ANY(${[...levels]}::text[]) ${asked}`;
        for (const { projectId, userId } of rows) projectsOf.set(userId, (projectsOf.get(userId) ?? new Set()).add(projectId));
        return projectsOf;
    }

    /** Whether the workspace has a guest at all, whatever becomes of their switch. Without one an open project shuts out nobody. */
    static async anyGuest(db: PrismaTx, tenantId: string): Promise<boolean> {
        return (await db.tenantMembership.findFirst({ where: { tenantId, role: { equals: 'PROJECT_GUEST' } }, select: { id: true } })) !== null;
    }

    /** The ids of the workspace's projects but these, archived and deleted ones too: what is hidden from a guest. */
    static async idsBut(db: PrismaTx, tenantId: string, projectIds: readonly string[]): Promise<string[]> {
        return (await db.$queryRaw<Array<{ id: string }>>`SELECT p."id" FROM "pm"."Project" p WHERE p."tenantId" = ${tenantId} AND NOT p."id" = ANY(${[...projectIds]}::text[]) ORDER BY p."id"`).map((p) => p.id);
    }

    /** Take a leaving member out of every project, private or not, a guest too. How many. */
    static async takeOutOfAll(db: PrismaTx, tenantId: string, userId: string): Promise<number> {
        return (await db.projectMember.deleteMany({ where: { tenantId, userId } })).count;
    }

    // ─── 8.4d: the acts ───────────────────────────────────────────────────

    /**
     * Hold a project's row for a change of who sees it, and say how it stands. Two
     * such changes take turns; a write to the project's items does not wait. Null for
     * a project that is deleted or not there.
     */
    static async hold(db: PrismaTx, ctx: Tenant, projectId: string): Promise<{ isPrivate: boolean } | null> {
        const rows = await db.$queryRaw<Array<{ isPrivate: boolean }>>`
            SELECT p."isPrivate" FROM "pm"."Project" p
             WHERE p."id" = ${projectId} AND p."tenantId" = ${ctx.tenantId} AND p."deletedAt" IS NULL
               FOR NO KEY UPDATE`;
        return rows[0] ?? null;
    }

    /**
     * Hold the rows of the projects something moves between, in the order of their
     * ids, against {@link hold}: whoever moves then reads who sees each, and it stays
     * so until the move is committed. The same mode as there, since a mover may go on
     * to mark one of them ({@link askCleanup}): two that shared the row would wait for
     * each other.
     */
    static async holdForMove(db: PrismaTx, ctx: Tenant, projectIds: readonly (string | null)[]): Promise<void> {
        const ids = [...new Set(projectIds.filter((id) => id !== null))];
        if (ids.length === 0) return;
        await db.$executeRaw`
            SELECT 1 FROM "pm"."Project" p WHERE p."tenantId" = ${ctx.tenantId} AND p."id" = ANY(${ids}::text[]) ORDER BY p."id" FOR NO KEY UPDATE`;
    }

    /** Take turns with whoever else makes a project of the workspace private, so that the limit holds; how many there are. */
    static async countPrivateHeld(db: PrismaTx, ctx: Tenant): Promise<number> {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pm-private-projects:${ctx.tenantId}`}))`;
        const [row] = await db.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM "pm"."Project" p WHERE p."tenantId" = ${ctx.tenantId} AND p."isPrivate"`;
        return Number(row!.n);
    }

    /** Make a held project private, or open it. */
    static async setPrivate(db: PrismaTx, ctx: Tenant, projectId: string, isPrivate: boolean): Promise<void> {
        await db.project.updateMany({ where: { id: projectId, tenantId: ctx.tenantId }, data: { isPrivate, version: { increment: 1 } } });
        recordNotice(db, ctx.tenantId, ...projectNotices([projectId]));
    }

    /** Who is in a private project, whoever asks; the caller has asked whether they may know. Never its guests, who are in it whether it is private or not. */
    static async peopleOf(db: PrismaTx, ctx: Tenant, projectId: string): Promise<Array<{ userId: string; addedById: string; createdAt: Date }>> {
        return db.projectMember.findMany({
            where: { tenantId: ctx.tenantId, projectId, guestLevel: null },
            orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }],
            take: PEOPLE_TAKE,
            select: { userId: true, addedById: true, createdAt: true },
        });
    }

    /** Put people in a held project; whoever is in it already stays as they were put in. */
    static async putIn(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId' | 'userId'>, projectId: string, userIds: readonly string[]): Promise<void> {
        if (userIds.length === 0) return;
        await db.projectMember.createMany({ data: [...new Set(userIds)].map((userId) => ({ tenantId: ctx.tenantId, projectId, userId, addedById: ctx.userId })), skipDuplicates: true });
        recordNotice(db, ctx.tenantId, ...projectNotices([projectId]));
    }

    /** Take people out of a held project, or everybody; its guests stay, for whoever opens or closes a project says nothing of them. How many. */
    static async takeOut(db: PrismaTx, ctx: Tenant, projectId: string, userIds?: readonly string[]): Promise<number> {
        const { count } = await db.projectMember.deleteMany({ where: { tenantId: ctx.tenantId, projectId, guestLevel: null, ...(userIds ? { userId: { in: [...userIds] } } : {}) } });
        if (count > 0) recordNotice(db, ctx.tenantId, ...projectNotices([projectId]));
        return count;
    }

    // ─── 8.4g: the guests ─────────────────────────────────────────────────

    /** The guests of a project, oldest first; the caller has asked whether they may know. */
    static async guestsOf(db: PrismaTx, ctx: Tenant, projectId: string): Promise<GuestPlace[]> {
        const rows = await db.projectMember.findMany({
            where: { tenantId: ctx.tenantId, projectId, guestLevel: { not: null } },
            orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }],
            take: PEOPLE_TAKE,
            select: { userId: true, guestLevel: true, addedById: true, createdAt: true },
        });
        return rows.flatMap((r) => (isPmGuestLevel(r.guestLevel) ? [{ ...r, level: r.guestLevel }] : []));
    }

    /** Whoever is a guest of one of these projects, or of any (8.4h: which guests a page of the workspace may name, asked with the projects its reader sees). */
    static async guestsAmong(db: PrismaTx, ctx: Tenant, among?: readonly string[]): Promise<Set<string>> {
        const rows = await db.projectMember.findMany({
            where: { tenantId: ctx.tenantId, guestLevel: { not: null }, ...(among ? { projectId: { in: [...among] } } : {}) },
            distinct: ['userId'],
            orderBy: { userId: 'asc' },
            take: PEOPLE_TAKE,
            select: { userId: true },
        });
        return new Set(rows.map((r) => r.userId));
    }

    /** The projects one person is a guest of, by id: archived and deleted ones too, since a place in one keeps them in the workspace. */
    static async placesOf(db: PrismaTx, ctx: Tenant, userId: string): Promise<string[]> {
        return (await db.projectMember.findMany({ where: { tenantId: ctx.tenantId, userId, guestLevel: { not: null } }, orderBy: { projectId: 'asc' }, take: PEOPLE_TAKE, select: { projectId: true } })).map((r) => r.projectId);
    }

    /** The level one guest has in each of their projects. Whether they see one is `guestsIn`'s to say, which asks the switches too. */
    static async levelsOf(db: PrismaTx, ctx: Tenant, userId: string): Promise<Map<string, PmGuestLevel>> {
        const rows = await db.projectMember.findMany({ where: { tenantId: ctx.tenantId, userId, guestLevel: { not: null } }, orderBy: { projectId: 'asc' }, take: PEOPLE_TAKE, select: { projectId: true, guestLevel: true } });
        return new Map(rows.flatMap((r) => (isPmGuestLevel(r.guestLevel) ? [[r.projectId, r.guestLevel] as const] : [])));
    }

    /** How many projects each of these people is a guest of. */
    static async countPlaces(db: PrismaTx, ctx: Tenant, userIds: readonly string[]): Promise<Map<string, number>> {
        if (userIds.length === 0) return new Map();
        const rows = await db.projectMember.groupBy({ by: ['userId'], where: { tenantId: ctx.tenantId, userId: { in: [...userIds] }, guestLevel: { not: null } }, _count: { projectId: true } });
        return new Map(rows.map((r) => [r.userId, r._count.projectId]));
    }

    /**
     * Take turns with whoever else changes who is a guest of the workspace: two
     * invitations to one address, one to the last free place, and an end beside a new
     * place each read what the other left. Taken before a project's row ({@link hold}).
     */
    static async holdGuests(db: PrismaTx, tenantId: string): Promise<void> {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pm-project-guests:${tenantId}`}))`;
    }

    /**
     * Put a guest in a held project at a level: the row of `ProjectMember` that lets them
     * see it. Their membership stands already, as PROJECT_GUEST: a trigger refuses the row
     * of anybody else (`project_member_level_is_a_guests`).
     */
    static async putGuestIn(db: PrismaTx, ctx: Tenant, projectId: string, guest: { userId: string; level: PmGuestLevel; addedById: string; since?: Date }): Promise<void> {
        const { userId, level: guestLevel, addedById, since } = guest;
        await db.projectMember.create({ data: { tenantId: ctx.tenantId, projectId, userId, addedById, guestLevel, ...(since ? { createdAt: since } : {}) } });
        recordNotice(db, ctx.tenantId, ...projectNotices([projectId]));
    }

    /** Take a guest out of a held project. False when they were not in it. */
    static async takeGuestOut(db: PrismaTx, ctx: Tenant, projectId: string, userId: string): Promise<boolean> {
        const { count } = await db.projectMember.deleteMany({ where: { tenantId: ctx.tenantId, projectId, userId, guestLevel: { not: null } } });
        if (count > 0) recordNotice(db, ctx.tenantId, ...projectNotices([projectId]));
        return count > 0;
    }

    /**
     * Give a guest another level: their row deleted and written again in one transaction,
     * because nobody may update one (the grants of `20270302140000`), which keeps who let
     * them in and when as they were. Who changed the level is in the audit log.
     */
    static async changeGuestLevel(db: PrismaTx, ctx: Tenant, projectId: string, place: GuestPlace, level: PmGuestLevel): Promise<void> {
        await ProjectAccessRepository.takeGuestOut(db, ctx, projectId, place.userId);
        await ProjectAccessRepository.putGuestIn(db, ctx, projectId, { userId: place.userId, level, addedById: place.addedById, since: place.createdAt });
    }

    // ─── 8.4d: what the clean-up owes ─────────────────────────────────────

    /** Somebody lost sight of the project now: the clean-up is due, whatever becomes of its job. */
    static async askCleanup(db: PrismaTx, ctx: Tenant, projectId: string, now: Date): Promise<void> {
        // Raw, as below: nothing a reader sees changes, so `updatedAt` stands.
        await db.$executeRaw`UPDATE "pm"."Project" SET "accessCleanupAskedAt" = ${now} WHERE "id" = ${projectId} AND "tenantId" = ${ctx.tenantId}`;
    }

    /** The same of several projects at once, held in the order of their ids like every other write of several. How many. */
    static async askCleanups(db: PrismaTx, ctx: Tenant, projectIds: readonly string[], now: Date): Promise<number> {
        return db.$executeRaw`
            WITH held AS MATERIALIZED (
                SELECT "id" FROM "pm"."Project" WHERE "tenantId" = ${ctx.tenantId} AND "id" = ANY(${[...projectIds]}::text[]) ORDER BY "id" FOR NO KEY UPDATE)
            UPDATE "pm"."Project" p SET "accessCleanupAskedAt" = ${now} FROM held WHERE p."id" = held."id" AND p."tenantId" = ${ctx.tenantId}`;
    }

    /** The live projects whose clean-up is due, or one of them; an index of its own holds them alone. A deleted one waits: its restore asks again. */
    static async cleanupsAsked(db: PrismaTx, ctx: Tenant, take: number, projectId?: string): Promise<Array<{ id: string; askedAt: Date }>> {
        const one = projectId === undefined ? Prisma.empty : Prisma.sql`AND p."id" = ${projectId}`;
        return db.$queryRaw<Array<{ id: string; askedAt: Date }>>`
            SELECT p."id", p."accessCleanupAskedAt" AS "askedAt" FROM "pm"."Project" p
             WHERE p."tenantId" = ${ctx.tenantId} AND p."accessCleanupAskedAt" IS NOT NULL AND p."deletedAt" IS NULL ${one}
             ORDER BY p."id" LIMIT ${take}`;
    }

    /** The clean-up asked for at `askedAt` is done. False when somebody lost sight of the project since: it is due again. */
    static async cleanupDone(db: PrismaTx, ctx: Tenant, project: { id: string; askedAt: Date }): Promise<boolean> {
        return (await db.$executeRaw`UPDATE "pm"."Project" SET "accessCleanupAskedAt" = NULL WHERE "id" = ${project.id} AND "tenantId" = ${ctx.tenantId} AND "accessCleanupAskedAt" = ${project.askedAt}`) > 0;
    }
}
