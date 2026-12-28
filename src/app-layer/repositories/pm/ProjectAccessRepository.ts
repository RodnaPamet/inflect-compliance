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
import type { RequestContext } from '@/app-layer/types';
import type { PmGuestLevel } from '@/lib/modules/pm/contract/guest-routes';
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

/** More than one project may hold (`PROJECT_PEOPLE_MAX`), so that a list is never cut in silence. */
const PEOPLE_TAKE = 1_000;

const NONE_PRIVATE: ProjectAccess = { privateIds: [], peopleIn: new Map(), allIds: [] };

export class ProjectAccessRepository {
    /**
     * The private projects of a workspace, and which of `userIds` are in them. With
     * `among`, of those projects alone: for what is about one record, which need not
     * read the workspace's projects.
     */
    static async accessOf(db: PrismaTx, tenantId: string, userIds: readonly string[], among?: readonly string[]): Promise<ProjectAccess> {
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
     */
    static async guestsIn(db: PrismaTx, tenantId: string, userIds: readonly string[], levels: readonly PmGuestLevel[], among?: readonly string[]): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
        const rows = await db.projectMember.findMany({
            where: { tenantId, userId: { in: [...new Set(userIds)] }, guestLevel: { in: [...levels] }, ...(among ? { projectId: { in: [...among] } } : {}) },
            select: { projectId: true, userId: true },
        });
        const projectsOf = new Map<string, Set<string>>();
        for (const { projectId, userId } of rows) projectsOf.set(userId, (projectsOf.get(userId) ?? new Set()).add(projectId));
        return projectsOf;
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
