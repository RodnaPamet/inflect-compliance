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
 */
import { Prisma } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';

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

    /** Take a leaving member out of every project, private or not. How many. */
    static async takeOutOfAll(db: PrismaTx, tenantId: string, userId: string): Promise<number> {
        return (await db.projectMember.deleteMany({ where: { tenantId, userId } })).count;
    }
}
