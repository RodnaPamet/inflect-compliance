/**
 * What people hold in a project, and what of the workspace reaches it (Islestone
 * module 8.4d; Islestone's roadmap 8.4, same licensor).
 *
 * Whoever loses sight of a project must not go on being named in it as somebody work
 * waits for. {@link heldIn} counts what each person holds, {@link itemsHeldBy} and
 * {@link heldOn} find it, and the three share one statement of what "holds" means
 * (`itemHoldings`), so the number a dialog says is the number the act takes off
 * (`usecases/pm/project-outsiders.ts`).
 *
 * Counted are live records alone. An open item's assignee and the people in its
 * fields; a closed item keeps them, as the record of who did the work, and somebody
 * who opens it again takes them off there. A deleted item or page is asked when it is
 * restored.
 */
import { Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import type { HeldAs } from '@/lib/pm/projects/access';

import { ReviewRepository } from './ReviewRepository';

type Ctx = Pick<RequestContext, 'tenantId'>;

/** One person, one item, one way of being named on it. */
export interface ItemHolding {
    as: HeldAs;
    userId: string;
    workItemId: string;
}

/** Who is named how on the items `i` that meet `on`. The one statement of it. */
function itemHoldings(on: Prisma.Sql): Prisma.Sql {
    return Prisma.sql`
    SELECT 'ASSIGNEE' AS "as", i."assigneeId" AS "userId", i."id" AS "workItemId"
      FROM "pm"."WorkItem" i
     WHERE ${on} AND i."deletedAt" IS NULL AND i."assigneeId" IS NOT NULL AND i."stateCategory" NOT IN ('DONE', 'CANCELLED')
    UNION ALL
    SELECT 'WAITING_ON', i."waitingOnUserId", i."id"
      FROM "pm"."WorkItem" i
     WHERE ${on} AND i."deletedAt" IS NULL AND i."waitingOnUserId" IS NOT NULL
    UNION ALL
    SELECT DISTINCT 'PERSON_FIELD', v."userId", i."id"
      FROM "pm"."WorkItem" i
      JOIN "pm"."CustomFieldValue" v ON v."workItemId" = i."id" AND v."tenantId" = i."tenantId" AND v."userId" IS NOT NULL
     WHERE ${on} AND i."deletedAt" IS NULL AND i."stateCategory" NOT IN ('DONE', 'CANCELLED')
    UNION ALL
    ${ReviewRepository.askedOnItems(on)}
    UNION ALL
    SELECT 'WATCHER', w."userId", i."id"
      FROM "pm"."WorkItem" i
      JOIN "pm"."WorkItemWatcher" w ON w."workItemId" = i."id" AND w."tenantId" = i."tenantId"
     WHERE ${on} AND i."deletedAt" IS NULL
    UNION ALL
    SELECT 'DELEGATE', d."startedByUserId", i."id"
      FROM "pm"."WorkItem" i
      JOIN "pm"."DelegateSession" d ON d."workItemId" = i."id" AND d."tenantId" = i."tenantId" AND d."status" IN ('PENDING', 'ACTIVE', 'AWAITING_INPUT')
     WHERE ${on} AND i."deletedAt" IS NULL`;
}

/** What people hold in a project beside its items. */
function otherHoldings(tenantId: string, projectId: string): Prisma.Sql {
    return Prisma.sql`
    SELECT 'PAGE_WATCHER' AS "as", w."userId", p."id" AS "of"
      FROM "pm"."Page" p JOIN "pm"."PageWatcher" w ON w."pageId" = p."id" AND w."tenantId" = p."tenantId"
     WHERE p."tenantId" = ${tenantId} AND p."projectId" = ${projectId} AND p."deletedAt" IS NULL
    UNION ALL
    SELECT 'SIGNER', o."signerUserId", o."id"
      FROM "pm"."ChecklistRecord" r JOIN "pm"."ChecklistSignOff" o ON o."recordId" = r."id" AND o."tenantId" = r."tenantId" AND o."signedAt" IS NULL AND o."supersededAt" IS NULL
     WHERE r."tenantId" = ${tenantId} AND r."projectId" = ${projectId} AND r."status" = 'STARTED' AND o."signerUserId" IS NOT NULL
    UNION ALL
    SELECT 'REPORT_WRITER', d."ownerUserId", d."id"
      FROM "pm"."StatusReportDefinition" d
     WHERE d."tenantId" = ${tenantId} AND d."projectId" = ${projectId} AND d."ownerUserId" IS NOT NULL
    UNION ALL
    SELECT 'TEMPLATE', t."assigneeId", t."id"
      FROM "pm"."WorkItemTemplate" t
     WHERE t."tenantId" = ${tenantId} AND t."projectId" = ${projectId} AND t."assigneeId" IS NOT NULL
    UNION ALL
    SELECT 'INTAKE', n."userId", n."projectId"
      FROM "pm"."IntakeNotifyMember" n
     WHERE n."tenantId" = ${tenantId} AND n."projectId" = ${projectId}`;
}

/** What of theirs names the project and simply stops. */
function stopping(tenantId: string, projectId: string): Prisma.Sql {
    return Prisma.sql`
    SELECT 'REPEAT' AS "as", r."ownerUserId" AS "userId", r."id" AS "of"
      FROM "pm"."WorkItemRecurrence" r JOIN "pm"."WorkItem" i ON i."id" = r."sourceWorkItemId" AND i."tenantId" = r."tenantId"
     WHERE r."tenantId" = ${tenantId} AND i."projectId" = ${projectId} AND i."deletedAt" IS NULL AND r."heldAt" IS NULL AND r."nextOccurrenceOn" IS NOT NULL
    UNION ALL
    SELECT 'REPORT_READER', m."userId", d."id"
      FROM "pm"."StatusReportDefinition" d JOIN "pm"."RecipientListMember" m ON m."listId" = d."recipientListId" AND m."tenantId" = d."tenantId"
     WHERE d."tenantId" = ${tenantId} AND d."projectId" = ${projectId} AND d."archivedAt" IS NULL
    UNION ALL
    SELECT DISTINCT 'CALENDAR', c."userId", c."id"
      FROM "pm"."CalendarConnection" c JOIN "pm"."CalendarSyncedEvent" e ON e."connectionId" = c."id" AND e."tenantId" = c."tenantId"
      LEFT JOIN "pm"."WorkItem" i ON i."id" = e."workItemId" AND i."tenantId" = e."tenantId"
      LEFT JOIN "pm"."Milestone" m ON m."id" = e."milestoneId" AND m."tenantId" = e."tenantId"
     WHERE c."tenantId" = ${tenantId} AND (i."projectId" = ${projectId} OR m."projectId" = ${projectId})`;
}

const itemsOfProject = (tenantId: string, projectId: string) => Prisma.sql`i."tenantId" = ${tenantId} AND i."projectId" = ${projectId}`;
const itemsNamed = (tenantId: string, ids: readonly string[]) => Prisma.sql`i."tenantId" = ${tenantId} AND i."id" = ANY(${[...ids]}::text[])`;

/** Rules and webhooks whose names one preview reads, and rules whose settings it reads. */
const NAMED_READ = 200;
const SETTINGS_READ = 2_000;

export class ProjectHoldingsRepository {
    /** What each person named in the project holds there, counted: a row a person and way, so bounded by the workspace's people. */
    static async heldIn(db: PrismaTx, ctx: Ctx, projectId: string): Promise<Array<{ as: HeldAs; userId: string; count: number }>> {
        return db.$queryRaw`
            SELECT h."as", h."userId", count(*)::int AS "count" FROM (
                ${itemHoldings(itemsOfProject(ctx.tenantId, projectId))}
                UNION ALL ${otherHoldings(ctx.tenantId, projectId)}
                UNION ALL ${stopping(ctx.tenantId, projectId)}
            ) h GROUP BY h."as", h."userId" ORDER BY h."userId", h."as"`;
    }

    /** Whom the project's live items name, each person once. */
    static async namedOnItemsOf(db: PrismaTx, ctx: Ctx, projectId: string): Promise<string[]> {
        const rows = await db.$queryRaw<Array<{ userId: string }>>`SELECT DISTINCT h."userId" FROM (${itemHoldings(itemsOfProject(ctx.tenantId, projectId))}) h ORDER BY 1`;
        return rows.map((r) => r.userId);
    }

    /**
     * The project's items that name any of these people, by id: those after one, at most
     * `take`, which goes through the whole project; or, `among` a few, those that still do.
     */
    static async itemsHeldBy(db: PrismaTx, ctx: Ctx, projectId: string, userIds: readonly string[], of: { after: string | null } | { among: readonly string[] }, take: number): Promise<string[]> {
        const some = 'among' in of ? Prisma.sql`i."id" = ANY(${[...of.among]}::text[])` : Prisma.sql`i."id" > ${of.after ?? ''}`;
        const on = Prisma.sql`${itemsOfProject(ctx.tenantId, projectId)} AND ${some}`;
        const rows = await db.$queryRaw<Array<{ id: string }>>`
            SELECT DISTINCT h."workItemId" AS "id" FROM (${itemHoldings(on)}) h WHERE h."userId" = ANY(${[...userIds]}::text[]) ORDER BY 1 LIMIT ${take}`;
        return rows.map((r) => r.id);
    }

    /** Who is named how on these items. */
    static async heldOn(db: PrismaTx, ctx: Ctx, workItemIds: readonly string[]): Promise<ItemHolding[]> {
        if (workItemIds.length === 0) return [];
        return db.$queryRaw`SELECT h."as", h."userId", h."workItemId" FROM (${itemHoldings(itemsNamed(ctx.tenantId, workItemIds))}) h ORDER BY h."workItemId", h."as", h."userId"`;
    }

    /** Whom the project names beside its items: what is taken off them there. */
    static async heldBesideItems(db: PrismaTx, ctx: Ctx, projectId: string): Promise<Array<{ as: HeldAs; userId: string; count: number }>> {
        return db.$queryRaw`SELECT h."as", h."userId", count(*)::int AS "count" FROM (${otherHoldings(ctx.tenantId, projectId)}) h GROUP BY 1, 2 ORDER BY 2, 1`;
    }

    /** Who watches these pages. */
    static async watchersOfPages(db: PrismaTx, ctx: Ctx, pageIds: readonly string[]): Promise<Array<{ userId: string; count: number }>> {
        if (pageIds.length === 0) return [];
        return db.$queryRaw`SELECT w."userId", count(*)::int AS "count" FROM "pm"."PageWatcher" w WHERE w."tenantId" = ${ctx.tenantId} AND w."pageId" = ANY(${[...pageIds]}::text[]) GROUP BY 1 ORDER BY 1`;
    }

    // ─── What of the workspace reaches a project ──────────────────────────

    /** The workspace's rules that are on, and how many the project has of its own. */
    static async rulesAround(db: PrismaTx, ctx: Ctx, projectId: string) {
        const live = { tenantId: ctx.tenantId, deletedAt: null, status: 'ENABLED' as const };
        const of = { ...live, projectId: null };
        const count = await db.pmAutomationRule.count({ where: of });
        const named = await db.pmAutomationRule.findMany({ where: of, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: NAMED_READ, select: { name: true } });
        const own = await db.pmAutomationRule.count({ where: { ...live, projectId } });
        return { count, names: named.map((r) => r.name), own };
    }

    /** The live rules, the workspace's or this project's, that send a notice or make a work item, with their settings. */
    static async rulesThatWrite(db: PrismaTx, ctx: Ctx, projectId: string) {
        return db.pmAutomationRule.findMany({
            where: { tenantId: ctx.tenantId, deletedAt: null, status: 'ENABLED', OR: [{ projectId: null, actionType: 'CREATE_WORK_ITEM' }, { projectId, actionType: 'NOTIFY' }] },
            orderBy: { id: 'asc' },
            take: SETTINGS_READ,
            select: { projectId: true, actionType: true, actionConfigJson: true },
        });
    }

    /** The workspace's webhooks that are on, and how many the project has of its own. */
    static async webhooksAround(db: PrismaTx, ctx: Ctx, projectId: string) {
        const live = { tenantId: ctx.tenantId, deletedAt: null, status: 'ENABLED' as const };
        const named = await db.webhook.findMany({ where: { ...live, projectId: null }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: NAMED_READ, select: { name: true } });
        const count = await db.webhook.count({ where: { ...live, projectId: null } });
        const own = await db.webhook.count({ where: { ...live, projectId } });
        return { count, names: named.map((w) => w.name), own };
    }

    /**
     * Single numbers of the workspace about one project, in one read. The deliveries
     * still to go out are asked state by state, each in the words of the partial index
     * that holds them alone: asked together, the read walks every delivery ever made.
     */
    static async around(db: PrismaTx, ctx: Ctx, projectId: string, now: Date): Promise<{ deliveries: number; apiKeys: number; views: number; dashboards: number }> {
        const names = `%${projectId}%`;
        const [row] = await db.$queryRaw<Array<{ deliveries: number; apiKeys: number; views: number; dashboards: number }>>`
            SELECT
              (SELECT count(*)::int FROM (
                   SELECT q."tenantId", q."webhookId", q."entityId" FROM "pm"."WebhookDelivery" q WHERE q."tenantId" = ${ctx.tenantId} AND q."status" = 'PENDING'
                   UNION ALL
                   SELECT o."tenantId", o."webhookId", o."entityId" FROM "pm"."WebhookDelivery" o WHERE o."tenantId" = ${ctx.tenantId} AND o."status" = 'SENDING') d
                 JOIN "pm"."Webhook" w ON w."id" = d."webhookId" AND w."tenantId" = d."tenantId" AND w."projectId" IS NULL
                WHERE (EXISTS (SELECT 1 FROM "pm"."WorkItem" i WHERE i."id" = d."entityId" AND i."tenantId" = d."tenantId" AND i."projectId" = ${projectId})
                    OR EXISTS (SELECT 1 FROM "pm"."Page" p WHERE p."id" = d."entityId" AND p."tenantId" = d."tenantId" AND p."projectId" = ${projectId}))) AS "deliveries",
              (SELECT count(*)::int FROM "TenantApiKey" k
                WHERE k."tenantId" = ${ctx.tenantId} AND k."revokedAt" IS NULL AND (k."expiresAt" IS NULL OR k."expiresAt" > ${now})
                  AND k."scopes"::text LIKE '%"pm%'
                  AND NOT EXISTS (SELECT 1 FROM "pm"."ApiKeyProjectLimit" l WHERE l."apiKeyId" = k."id" AND l."tenantId" = k."tenantId")) AS "apiKeys",
              (SELECT count(*)::int FROM "pm"."SavedView" v
                WHERE v."tenantId" = ${ctx.tenantId} AND v."visibility" = 'SHARED' AND v."projectId" IS DISTINCT FROM ${projectId} AND v."configJson"::text LIKE ${names}) AS "views",
              (SELECT count(*)::int FROM "pm"."Dashboard" b
                WHERE b."tenantId" = ${ctx.tenantId} AND b."visibility" = 'SHARED'
                  AND EXISTS (SELECT 1 FROM "pm"."DashboardWidget" g WHERE g."dashboardId" = b."id" AND g."tenantId" = b."tenantId" AND g."configJson"::text LIKE ${names})) AS "dashboards"`;
        return row!;
    }
}
