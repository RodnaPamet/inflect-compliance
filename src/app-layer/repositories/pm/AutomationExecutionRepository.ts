/**
 * The run ledger, the hourly limits and the items rules made (Islestone module
 * A35b; Islestone's `AutomationExecutionRepository.ts`, sub-phase 5.1a, same
 * licensor; its owner decisions 621, 622, 626 and 628). Every query names the
 * workspace on top of row-level security.
 *
 * An execution's states move one way: PENDING, RUNNING, then SUCCEEDED, FAILED,
 * SKIPPED or TIMED_OUT; a refusal is inserted SKIPPED. Every move names the
 * state it leaves, so the watchdog and the engine never overwrite each other.
 */
import type { AutomationExecutionCause, Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

type Ctx = Pick<RequestContext, 'tenantId'>;

const executionSelect = {
    id: true,
    ruleId: true,
    rootExecutionId: true,
    depth: true,
    status: true,
    payloadJson: true,
} satisfies Prisma.PmAutomationExecutionSelect;

export type SourceExecution = Prisma.PmAutomationExecutionGetPayload<{ select: typeof executionSelect }>;

export interface ExecutionInsert {
    ruleId: string;
    ruleVersion: number;
    triggerEvent: string;
    entityType: string;
    entityId: string;
    idempotencyKey: string;
    rootExecutionId: string | null;
    sourceExecutionId: string | null;
    depth: number;
    triggeredBy: AutomationExecutionCause;
    payloadJson: Prisma.InputJsonValue;
}

/** How a running execution ends. */
export interface ExecutionEnd {
    status: 'SUCCEEDED' | 'FAILED' | 'SKIPPED' | 'TIMED_OUT';
    failureReason: string | null;
    failureDetail?: string | null;
    outcomeJson?: Prisma.InputJsonValue;
}

export class AutomationExecutionRepository {
    /**
     * Insert-to-claim: `null` when the workspace already holds an execution
     * with this key (an event handled before, or by another worker), which is
     * then not run again. With `skipped`, the row says why nothing ran.
     */
    static async insertOnce(db: PrismaTx, ctx: Ctx, row: ExecutionInsert, at: Date, skipped?: string): Promise<string | null> {
        const { count } = await db.pmAutomationExecution.createMany({
            data: [{ tenantId: ctx.tenantId, ...row, ...(skipped ? { status: 'SKIPPED' as const, failureReason: skipped, finishedAt: at } : {}) }],
            skipDuplicates: true,
        });
        if (count === 0) return null;
        const made = await db.pmAutomationExecution.findUnique({
            where: { tenantId_idempotencyKey: { tenantId: ctx.tenantId, idempotencyKey: row.idempotencyKey } },
            select: { id: true },
        });
        return made?.id ?? null;
    }

    static async getById(db: PrismaTx, ctx: Ctx, id: string): Promise<SourceExecution | null> {
        return db.pmAutomationExecution.findFirst({ where: { id, tenantId: ctx.tenantId }, select: executionSelect });
    }

    /** PENDING to RUNNING. `false` when something else ended it first: the action must not run. */
    static async claim(db: PrismaTx, ctx: Ctx, id: string, at: Date): Promise<boolean> {
        const { count } = await db.pmAutomationExecution.updateMany({ where: { id, tenantId: ctx.tenantId, status: 'PENDING' }, data: { status: 'RUNNING', startedAt: at } });
        return count > 0;
    }

    /** PENDING to an end the action never reached: a limit refused it (SKIPPED), or nobody claimed it (FAILED). */
    static async endPending(db: PrismaTx, ctx: Ctx, id: string, status: 'SKIPPED' | 'FAILED', failureReason: string, at: Date): Promise<boolean> {
        const { count } = await db.pmAutomationExecution.updateMany({ where: { id, tenantId: ctx.tenantId, status: 'PENDING' }, data: { status, failureReason, finishedAt: at } });
        return count > 0;
    }

    /** RUNNING to its end. `false` when the watchdog ended it meanwhile: that record stands. */
    static async settle(db: PrismaTx, ctx: Ctx, id: string, end: ExecutionEnd, at: Date): Promise<boolean> {
        const { count } = await db.pmAutomationExecution.updateMany({ where: { id, tenantId: ctx.tenantId, status: 'RUNNING' }, data: { ...end, finishedAt: at } });
        return count > 0;
    }

    /** Executions of one rule about one entity in one cascade take turns, so two of them never both find they are the first (its decision 621). */
    static async lockRevisit(db: PrismaTx, ctx: Ctx, ruleId: string, entityId: string, rootExecutionId: string): Promise<void> {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`pm-automation-revisit:${ctx.tenantId}:${rootExecutionId}:${ruleId}:${entityId}`}, 0))`;
    }

    /** Has this rule already run for this entity in this cascade? The cascade's first execution counts; a refusal does not. */
    static async ranUnderRoot(db: PrismaTx, ctx: Ctx, ruleId: string, entityId: string, rootExecutionId: string): Promise<boolean> {
        const hit = await db.pmAutomationExecution.findFirst({
            where: { tenantId: ctx.tenantId, ruleId, entityId, status: { not: 'SKIPPED' }, OR: [{ rootExecutionId }, { id: rootExecutionId }] },
            select: { id: true },
        });
        return hit !== null;
    }

    /** RUNNING executions begun before `before`, with their rule's timeout, the oldest first (the watchdog). */
    static async runningSince(db: PrismaTx, ctx: Ctx, before: Date, take: number) {
        return db.pmAutomationExecution.findMany({
            where: { tenantId: ctx.tenantId, status: 'RUNNING', startedAt: { lt: before } },
            orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
            take,
            select: { id: true, startedAt: true, triggeredBy: true, rule: { select: { timeoutMinutes: true } } },
        });
    }

    /** PENDING executions made before `before` that nobody claimed (the watchdog). */
    static async pendingSince(db: PrismaTx, ctx: Ctx, before: Date, take: number) {
        return db.pmAutomationExecution.findMany({
            where: { tenantId: ctx.tenantId, status: 'PENDING', createdAt: { lt: before } },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take,
            select: { id: true, triggeredBy: true },
        });
    }

    /** Delete one page of executions made before `before` (its decision 628). Answers how many went. */
    static async purgePage(db: PrismaTx, ctx: Ctx, before: Date, take: number): Promise<number> {
        const page = await db.pmAutomationExecution.findMany({
            where: { tenantId: ctx.tenantId, createdAt: { lt: before } },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take,
            select: { id: true },
        });
        if (page.length === 0) return 0;
        const { count } = await db.pmAutomationExecution.deleteMany({ where: { tenantId: ctx.tenantId, id: { in: page.map((r) => r.id) } } });
        return count;
    }
}

// ─── The hourly limits (its decision 622) ─────────────────────────────────

/** The defaults, which are also the most a workspace may set (CHECKs). */
export const AUTOMATION_DEFAULT_LIMITS = { workspaceHourlyLimit: 5_000, ruleHourlyLimit: 500 } as const;

export class AutomationUsageRepository {
    /** The workspace's limits; no row is the defaults. */
    static async limits(db: PrismaTx, ctx: Ctx): Promise<{ workspaceHourlyLimit: number; ruleHourlyLimit: number }> {
        const row = await db.tenantAutomationSettings.findUnique({ where: { tenantId: ctx.tenantId }, select: { workspaceHourlyLimit: true, ruleHourlyLimit: true } });
        return row ?? AUTOMATION_DEFAULT_LIMITS;
    }

    /**
     * Count one execution against the hour, under each count's row lock: the
     * rule's first, so a rule at its own limit takes nothing from the
     * workspace's; then the workspace's, whose refusal gives the rule's back.
     * Answers which limit refused, or `null`.
     */
    static async count(db: PrismaTx, ctx: Ctx, ruleId: string, hourStart: Date, limits: { workspaceHourlyLimit: number; ruleHourlyLimit: number }): Promise<'rule' | 'workspace' | null> {
        const scope = `rule:${ruleId}`;
        if (!(await AutomationUsageRepository.take(db, ctx, scope, hourStart, limits.ruleHourlyLimit))) return 'rule';
        if (await AutomationUsageRepository.take(db, ctx, 'workspace', hourStart, limits.workspaceHourlyLimit)) return null;
        await db.$executeRaw`
            UPDATE "pm"."TenantAutomationUsage" SET "executionCount" = "executionCount" - 1
             WHERE "tenantId" = ${ctx.tenantId} AND "scope" = ${scope} AND "hourStart" = ${hourStart} AND "executionCount" > 0`;
        return 'workspace';
    }

    /** Claim the hour's one bell about a limit reached (its decision 622): `true` once per hour and count, so a flood of refusals tells people once. */
    static async claimLimitBell(db: PrismaTx, ctx: Ctx, refusedBy: 'rule' | 'workspace', ruleId: string, hourStart: Date, at: Date): Promise<boolean> {
        const { count } = await db.tenantAutomationUsage.updateMany({
            where: { tenantId: ctx.tenantId, scope: refusedBy === 'rule' ? `rule:${ruleId}` : 'workspace', hourStart, limitBellAt: null },
            data: { limitBellAt: at },
        });
        return count > 0;
    }

    private static async take(db: PrismaTx, ctx: Ctx, scope: string, hourStart: Date, limit: number): Promise<boolean> {
        const taken = await db.$executeRaw`
            INSERT INTO "pm"."TenantAutomationUsage" AS held ("tenantId", "scope", "hourStart", "executionCount")
            VALUES (${ctx.tenantId}, ${scope}, ${hourStart}, 1)
            ON CONFLICT ("tenantId", "scope", "hourStart") DO UPDATE
               SET "executionCount" = held."executionCount" + 1
             WHERE held."executionCount" < ${limit}`;
        return taken > 0;
    }

    /** Delete the counts of hours before `before`. */
    static async purgeBefore(db: PrismaTx, ctx: Ctx, before: Date): Promise<number> {
        const { count } = await db.tenantAutomationUsage.deleteMany({ where: { tenantId: ctx.tenantId, hourStart: { lt: before } } });
        return count;
    }
}

// ─── The items a rule made (its decision 626) ─────────────────────────────

export class AutomationCreatedWorkItemRepository {
    /** Executions of one rule for one source take turns, so two of them never both create. */
    static async lockSource(db: PrismaTx, ctx: Ctx, ruleId: string, sourceEntityId: string): Promise<void> {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`pm-automation-create:${ctx.tenantId}:${ruleId}:${sourceEntityId}`}, 0))`;
    }

    /** The live, open item this rule made for this source, if there is one. */
    static async openItemFor(db: PrismaTx, ctx: Ctx, ruleId: string, sourceEntityId: string): Promise<string | null> {
        const row = await db.automationCreatedWorkItem.findFirst({
            where: { tenantId: ctx.tenantId, ruleId, sourceEntityId, workItem: { deletedAt: null, stateCategory: { notIn: ['DONE', 'CANCELLED'] } } },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            select: { workItemId: true },
        });
        return row?.workItemId ?? null;
    }

    static async record(db: PrismaTx, ctx: Ctx, ruleId: string, sourceEntityId: string, workItemId: string): Promise<void> {
        await db.automationCreatedWorkItem.create({ data: { tenantId: ctx.tenantId, ruleId, sourceEntityId, workItemId } });
    }
}
