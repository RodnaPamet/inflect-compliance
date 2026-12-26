/**
 * The read only the weekly numbers make (Islestone module 9.1): who changed something in the
 * module in a window. Ids, never a name.
 */
import { Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

/** The most people one workspace's week reads. */
export const WEEKLY_PEOPLE_TAKE = 20_000;

interface Window {
    from: Date;
    to: Date;
}

/** An instant as the trail stores it: `timestamp(3)` in UTC. */
const stored = (at: Date): Prisma.Sql => Prisma.sql`(${at.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

export class WeeklyNumbersRepository {
    /**
     * The people with an audit entry about one of the module's records in the window: the
     * same "active" as the deployment's daily and monthly active users, who made a change.
     * A job, a key and an agent are no person. An entry names its record's model, and the
     * module's models are the tables of its schema (owner decision 808), so the database
     * says which entries are the module's and a new table needs no line here.
     */
    static async activePeople(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, w: Window): Promise<string[]> {
        const rows = await db.$queryRaw<Array<{ userId: string }>>(Prisma.sql`
            SELECT DISTINCT a."userId" AS "userId"
              FROM "public"."AuditLog" a
             WHERE a."tenantId" = ${ctx.tenantId}
               AND a."createdAt" >= ${stored(w.from)} AND a."createdAt" < ${stored(w.to)}
               AND a."actorType" = 'USER' AND a."userId" IS NOT NULL
               AND a."entity" IN (
                   SELECT c.relname::text FROM pg_catalog.pg_class c
                     JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                    WHERE n.nspname = 'pm' AND c.relkind = 'r')
             ORDER BY 1
             LIMIT ${WEEKLY_PEOPLE_TAKE}`);
        return rows.map((r) => r.userId);
    }
}
