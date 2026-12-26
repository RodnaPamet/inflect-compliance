/**
 * What My Work's first steps read and write (Islestone module 8.2): whether a
 * person is past them, which of the things exist, and the end itself.
 *
 * `standing` is one statement of `EXISTS` questions, each answered by the first
 * row that fits, so it costs the same in a workspace of any size; and it is asked
 * only of somebody who is not past the steps (`usecases/pm/first-steps.ts`).
 * What a person cannot see does not count for them.
 */
import { Prisma, Role } from '@prisma/client';

import type { ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { defaultPmRole } from '@/lib/modules/pm/contract/roles';
import type { FirstStepId } from '@/lib/pm/first-steps/types';

export type FirstStepsStanding = Record<FirstStepId, boolean> & {
    /** The live sample project's key prefix, the newest when a deleted one was restored beside another. */
    sampleKeyPrefix: string | null;
};

/** The workspace roles that bring somebody into the module; the confined ones do not. */
const ROLES_IN_THE_MODULE = Object.values(Role).filter((role) => defaultPmRole(role) !== null);

export class FirstStepsRepository {
    static async hasEnded(db: PrismaTx, ctx: RequestContext): Promise<boolean> {
        const row = await db.firstStepsEnd.findUnique({ where: { tenantId_userId: { tenantId: ctx.tenantId, userId: ctx.userId } }, select: { userId: true } });
        return row !== null;
    }

    /** The person is past the steps; a second time changes nothing. */
    static async end(db: PrismaTx, ctx: RequestContext): Promise<void> {
        await db.firstStepsEnd.createMany({ data: [{ tenantId: ctx.tenantId, userId: ctx.userId }], skipDuplicates: true });
    }

    /** Which of the things exist. The sample project and what is in it are nobody's first work, so they never count. */
    static async standing(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility): Promise<FirstStepsStanding> {
        const visible = v.kind === 'ALL' ? Prisma.sql`TRUE` : Prisma.sql`p."id" = ANY(${[...v.projectIds]}::text[])`;
        const own = Prisma.sql`p."tenantId" = ${ctx.tenantId} AND p."deletedAt" IS NULL AND ${visible}`;
        const [row] = await db.$queryRaw<FirstStepsStanding[]>(Prisma.sql`
            SELECT EXISTS (SELECT 1 FROM "pm"."Project" p WHERE ${own} AND NOT p."isSample") AS "project",
                   EXISTS (SELECT 1 FROM "pm"."WorkItem" w JOIN "pm"."Project" p ON p."id" = w."projectId" AND p."tenantId" = w."tenantId"
                            WHERE w."tenantId" = ${ctx.tenantId} AND w."deletedAt" IS NULL AND ${own} AND NOT p."isSample") AS "item",
                   EXISTS (SELECT 1 FROM "TenantMembership" m
                            WHERE m."tenantId" = ${ctx.tenantId} AND m."userId" <> ${ctx.userId} AND m."status" = 'ACTIVE'
                              AND m."role"::text = ANY(${ROLES_IN_THE_MODULE}::text[])) AS "people",
                   EXISTS (SELECT 1 FROM "pm"."WorkImport" i WHERE i."tenantId" = ${ctx.tenantId} AND i."status" = 'COMPLETED') AS "import",
                   EXISTS (SELECT 1 FROM "pm"."SavedView" s
                            WHERE s."tenantId" = ${ctx.tenantId}
                              AND (s."createdByUserId" = ${ctx.userId}
                                   OR (s."visibility" = 'SHARED'
                                       AND (s."projectId" IS NULL OR EXISTS (SELECT 1 FROM "pm"."Project" p WHERE p."id" = s."projectId" AND ${own}))))) AS "view",
                   (SELECT p."keyPrefix" FROM "pm"."Project" p
                     WHERE ${own} AND p."archivedAt" IS NULL AND p."isSample"
                     ORDER BY p."createdAt" DESC, p."id" LIMIT 1) AS "sampleKeyPrefix"`);
        return row!;
    }
}
