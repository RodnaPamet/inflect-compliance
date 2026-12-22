/**
 * The automation outbox (Islestone module A35a, A35b, A36a; the module map, decision 811):
 * the only reader and writer of `pm."AutomationEvent"`. Every query names the
 * workspace on top of row-level security.
 */
import { Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

type Ctx = Pick<RequestContext, 'tenantId'>;

/** One event as the recorder gathers it. Ids, enum values, names and counts only. */
export interface NewAutomationEvent {
    event: string;
    entityType: string;
    entityId: string;
    projectId: string | null;
    /** NULL for a work item's versioned write: the statement makes it of the item's id and the version the transaction leaves it at. */
    stableKey: string | null;
    actorUserId: string | null;
    actorType: string;
    data: Readonly<Record<string, unknown>>;
    rootExecutionId: string | null;
    sourceExecutionId: string | null;
    depth: number;
    /** The one rule a date or a schedule fires for (A36a), and when it may be handled. */
    targetRuleId?: string;
    dueAt?: Date | null;
}

/** An event to queue: at once, or at its time. */
export interface WaitingAutomationEvent {
    id: string;
    dueAt: Date | null;
}

const claimedSelect = {
    id: true,
    event: true,
    entityType: true,
    entityId: true,
    projectId: true,
    stableKey: true,
    actorUserId: true,
    actorType: true,
    dataJson: true,
    rootExecutionId: true,
    sourceExecutionId: true,
    depth: true,
    createdAt: true,
    attempts: true,
    targetRuleId: true,
    dueAt: true,
} satisfies Prisma.AutomationEventSelect;

/** An event as its handler reads it. */
export type ClaimedAutomationEvent = Prisma.AutomationEventGetPayload<{ select: typeof claimedSelect }>;

export class AutomationEventRepository {
    /**
     * Write the transaction's events, in one statement at its end, and only
     * those somebody listens to: a rule that is On and not on hold, or a
     * webhook that is On (A37c), one on hold included, which counts what it
     * misses. The workspace's own hear every event, a project's that project's
     * (decision 616). A workspace with neither writes nothing. What a sweep
     * fires for one rule (A36a) names it and is written for it alone. Answers
     * the rows, in the order the events were gathered.
     *
     * A work item's event carries the version the transaction leaves the item
     * at, read here under the row's own write lock, so two writes that raced
     * never share a key. A second event of one name for one item in one
     * transaction is numbered.
     */
    static async insertHeard(db: PrismaTx, ctx: Ctx, events: readonly NewAutomationEvent[]): Promise<WaitingAutomationEvent[]> {
        if (events.length === 0) return [];
        const rows = JSON.stringify(events.map((e, ordinal) => ({ ...e, ordinal })));
        const written = await db.$queryRaw<Array<{ id: string; ordinal: number }>>(Prisma.sql`
            WITH gathered AS (
                SELECT x.*, gen_random_uuid()::text AS "id",
                       row_number() OVER (PARTITION BY x."event", x."entityId" ORDER BY x."ordinal") AS "nth"
                  FROM jsonb_to_recordset(${rows}::jsonb) AS x(
                       "ordinal" int, "event" text, "entityType" text, "entityId" text, "projectId" text, "stableKey" text,
                       "actorUserId" text, "actorType" text, "data" jsonb, "rootExecutionId" text, "sourceExecutionId" text, "depth" int,
                       "targetRuleId" text, "dueAt" timestamp(3))
                 WHERE x."targetRuleId" IS NOT NULL
                    OR EXISTS (
                       SELECT 1 FROM "pm"."PmAutomationRule" r
                        WHERE r."tenantId" = ${ctx.tenantId} AND r."triggerEvent" = x."event"
                          AND r."status" = 'ENABLED' AND r."heldAt" IS NULL
                          AND (r."projectId" IS NULL OR r."projectId" = x."projectId"))
                    OR EXISTS (
                       SELECT 1 FROM "pm"."Webhook" h
                        WHERE h."tenantId" = ${ctx.tenantId} AND h."deletedAt" IS NULL AND h."status" = 'ENABLED'
                          AND x."event" = ANY (h."eventNames")
                          AND (h."projectId" IS NULL OR h."projectId" = x."projectId"))
            ), written AS (
                INSERT INTO "pm"."AutomationEvent"
                       ("id", "tenantId", "event", "entityType", "entityId", "projectId", "stableKey", "actorUserId", "actorType",
                        "dataJson", "rootExecutionId", "sourceExecutionId", "depth", "targetRuleId", "dueAt")
                SELECT g."id", ${ctx.tenantId}, g."event", g."entityType", g."entityId", g."projectId",
                       COALESCE(g."stableKey", g."entityId" || ':v' || w."version" || CASE WHEN g."nth" > 1 THEN ':' || g."nth" ELSE '' END),
                       g."actorUserId", g."actorType",
                       CASE WHEN w."id" IS NULL THEN g."data" ELSE g."data" || jsonb_build_object('version', w."version") END,
                       g."rootExecutionId", g."sourceExecutionId", g."depth", g."targetRuleId", g."dueAt"
                  FROM gathered g
                  LEFT JOIN "pm"."WorkItem" w ON g."entityType" = 'WorkItem' AND w."id" = g."entityId" AND w."tenantId" = ${ctx.tenantId}
                RETURNING "id"
            )
            SELECT g."id", g."ordinal" FROM gathered g JOIN written ON written."id" = g."id" ORDER BY g."ordinal"`);
        return written.map((r) => ({ id: r.id, dueAt: events[r.ordinal]!.dueAt ?? null }));
    }

    /**
     * Begin handling one event: count the attempt and hold it until
     * `leaseUntil`. `null` when it is gone, given up, or held by another
     * worker, whose work this would repeat.
     */
    static async claim(db: PrismaTx, ctx: Ctx, id: string, now: Date, leaseUntil: Date): Promise<ClaimedAutomationEvent | null> {
        const { count } = await db.automationEvent.updateMany({
            where: { id, tenantId: ctx.tenantId, gaveUpAt: null, OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] },
            data: { attempts: { increment: 1 }, leaseUntil },
        });
        if (count === 0) return null;
        return db.automationEvent.findFirst({ where: { id, tenantId: ctx.tenantId }, select: claimedSelect });
    }

    /** The event is handled: every webhook that listens has its delivery, and every rule its row. */
    static async handled(db: PrismaTx, ctx: Ctx, id: string): Promise<void> {
        await db.automationEvent.deleteMany({ where: { id, tenantId: ctx.tenantId } });
    }

    /** Handling failed: let the next attempt begin, or give up and say why. */
    static async release(db: PrismaTx, ctx: Ctx, id: string, giveUp: { at: Date; reason: string } | null): Promise<void> {
        await db.automationEvent.updateMany({
            where: { id, tenantId: ctx.tenantId, gaveUpAt: null },
            data: { leaseUntil: null, ...(giveUp ? { gaveUpAt: giveUp.at, failureReason: giveUp.reason } : {}) },
        });
    }

    /** Events nobody has begun or finished by now: recorded, and due if they waited for a time, before `before` and held by no one, the oldest first. */
    static async waiting(db: PrismaTx, ctx: Ctx, before: Date, now: Date, take: number): Promise<WaitingAutomationEvent[]> {
        return db.automationEvent.findMany({
            where: {
                tenantId: ctx.tenantId,
                gaveUpAt: null,
                createdAt: { lt: before },
                AND: [{ OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] }, { OR: [{ dueAt: null }, { dueAt: { lt: before } }] }],
            },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take,
            select: { id: true, dueAt: true },
        });
    }

    /** Delete the events given up before `before`. */
    static async purgeGivenUp(db: PrismaTx, ctx: Ctx, before: Date): Promise<number> {
        const { count } = await db.automationEvent.deleteMany({ where: { tenantId: ctx.tenantId, gaveUpAt: { lt: before } } });
        return count;
    }
}
