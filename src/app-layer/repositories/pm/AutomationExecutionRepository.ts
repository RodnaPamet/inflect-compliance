/**
 * The run ledger, the hourly limits and the items rules made (Islestone modules
 * A35b, A35d and A36b; Islestone's `AutomationExecutionRepository.ts`, sub-phase 5.1a, same
 * licensor; its owner decisions 621, 622, 626 and 628). Every query names the
 * workspace on top of row-level security.
 *
 * An execution's states move one way: PENDING, RUNNING, then SUCCEEDED, FAILED,
 * SKIPPED or TIMED_OUT, or CANCELLED by a person; a refusal is inserted SKIPPED.
 * Every move names the state it leaves, so the watchdog, a person's cancel and
 * the engine never overwrite each other.
 */
import { Prisma, type AutomationExecutionCause, type PmAutomationExecutionStatus } from '@prisma/client';

import type { ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { buildKeysetWhere, keysetOrderBy, type CursorPayload, type KeysetOrder } from '@/lib/pm/pagination';

type Ctx = Pick<RequestContext, 'tenantId'>;

const executionSelect = {
    id: true,
    ruleId: true,
    rootExecutionId: true,
    depth: true,
    status: true,
    payloadJson: true,
} satisfies Prisma.PmAutomationExecutionSelect;

const loggedSelect = {
    ...executionSelect,
    ruleVersion: true,
    triggerEvent: true,
    entityType: true,
    entityId: true,
    sourceExecutionId: true,
    triggeredBy: true,
    triggeredByUserId: true,
    failureReason: true,
    failureDetail: true,
    outcomeJson: true,
    startedAt: true,
    finishedAt: true,
    createdAt: true,
    rule: { select: { name: true } },
} satisfies Prisma.PmAutomationExecutionSelect;

/** An execution as people read it. */
export type LoggedExecution = Prisma.PmAutomationExecutionGetPayload<{ select: typeof loggedSelect }>;

const measuredSelect = { ruleId: true, status: true, failureReason: true, startedAt: true, finishedAt: true, createdAt: true } satisfies Prisma.PmAutomationExecutionSelect;

/** An execution as the figures count it. */
export type MeasuredExecution = Prisma.PmAutomationExecutionGetPayload<{ select: typeof measuredSelect }>;

/** A status written as a literal, which a partial index needs (`runningSince` says why). */
const STATUS_IS: Record<PmAutomationExecutionStatus, Prisma.Sql> = {
    PENDING: Prisma.sql`e."status" = 'PENDING'`,
    RUNNING: Prisma.sql`e."status" = 'RUNNING'`,
    SUCCEEDED: Prisma.sql`e."status" = 'SUCCEEDED'`,
    FAILED: Prisma.sql`e."status" = 'FAILED'`,
    SKIPPED: Prisma.sql`e."status" = 'SKIPPED'`,
    TIMED_OUT: Prisma.sql`e."status" = 'TIMED_OUT'`,
    CANCELLED: Prisma.sql`e."status" = 'CANCELLED'`,
};

/** The ledger's order, the newest first. */
export const EXECUTION_ORDER: KeysetOrder<'createdAt'> = { column: 'createdAt', direction: 'desc', kind: 'date' };

/** Which executions one read of the ledger answers. */
interface ExecutionFilters {
    ruleId?: string;
    status?: PmAutomationExecutionStatus;
    /** A cascade, its first execution included. */
    rootExecutionId?: string;
}

/**
 * The condition under which a reader who does not see every project sees an execution
 * (8.4b): its rule is the workspace's or of a project they see, its event is about no
 * project or one they see, and no item it was about, or made, stands in another. A
 * rule of the whole workspace ran on every project while they were open, so its log
 * outlives a project that is private since.
 */
const seenBy = (projectIds: readonly string[]): Prisma.Sql => Prisma.sql`
    AND EXISTS (SELECT 1 FROM "pm"."PmAutomationRule" r WHERE r."id" = e."ruleId" AND r."tenantId" = e."tenantId" AND (r."projectId" IS NULL OR r."projectId" = ANY(${[...projectIds]}::text[])))
    AND (e."payloadJson"->>'projectId' IS NULL OR e."payloadJson"->>'projectId' = ANY(${[...projectIds]}::text[]))
    AND NOT EXISTS (
        SELECT 1 FROM "pm"."WorkItem" i
         WHERE i."tenantId" = e."tenantId" AND i."id" IN (e."entityId", e."payloadJson"->'data'->>'workItemId', e."outcomeJson"->>'workItemId')
           AND i."projectId" <> ALL(${[...projectIds]}::text[]))`;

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
    /** Whoever ran it by hand; nobody otherwise (CHECK). */
    triggeredByUserId: string | null;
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

    /** The keys among `keys` that have an execution: what a sweep need not fire again (A36a). */
    static async ranKeys(db: PrismaTx, ctx: Ctx, keys: readonly string[]): Promise<Set<string>> {
        if (keys.length === 0) return new Set();
        const rows = await db.pmAutomationExecution.findMany({ where: { tenantId: ctx.tenantId, idempotencyKey: { in: [...keys] } }, take: keys.length, select: { idempotencyKey: true } });
        return new Set(rows.map((r) => r.idempotencyKey));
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

    /** One execution as people read it, if the caller sees what it was about. */
    static async logged(db: PrismaTx, ctx: Ctx, v: ProjectVisibility, id: string): Promise<LoggedExecution | null> {
        if (v.kind === 'GRANTED') {
            const seen = await db.$queryRaw<unknown[]>`SELECT 1 FROM "pm"."PmAutomationExecution" e WHERE e."tenantId" = ${ctx.tenantId} AND e."id" = ${id} ${seenBy(v.projectIds)}`;
            if (seen.length === 0) return null;
        }
        return db.pmAutomationExecution.findFirst({ where: { id, tenantId: ctx.tenantId }, select: loggedSelect });
    }

    /** One page of the ledger, of the executions the caller sees. */
    static async page(db: PrismaTx, ctx: Ctx, v: ProjectVisibility, { rootExecutionId, ...filters }: ExecutionFilters, after: CursorPayload | undefined, take: number): Promise<LoggedExecution[]> {
        if (v.kind === 'GRANTED' || (filters.status && !rootExecutionId)) {
            const ids = await AutomationExecutionRepository.pageIds(db, ctx, v, { ...filters, rootExecutionId }, after, take);
            if (ids.length === 0) return [];
            return db.pmAutomationExecution.findMany({ where: { tenantId: ctx.tenantId, id: { in: ids } }, orderBy: keysetOrderBy(EXECUTION_ORDER), take: ids.length, select: loggedSelect });
        }
        return db.pmAutomationExecution.findMany({
            where: { tenantId: ctx.tenantId, ...filters, AND: [...(rootExecutionId ? [{ OR: [{ rootExecutionId }, { id: rootExecutionId }] }] : []), ...(after ? [buildKeysetWhere(EXECUTION_ORDER, after)] : [])] },
            orderBy: keysetOrderBy(EXECUTION_ORDER),
            take,
            select: loggedSelect,
        });
    }

    /**
     * One page's ids of the executions in one status (A41d), or of those a reader
     * who does not see every project sees (`seenBy`, 8.4b). Every status but
     * SUCCEEDED is answered by `PmAutomationExecution_not_succeeded`, which holds
     * only those: a status nothing has costs the few pages of what did not
     * succeed, not a walk of every execution the workspace keeps.
     */
    private static async pageIds(
        db: PrismaTx,
        ctx: Ctx,
        v: ProjectVisibility,
        { ruleId, status, rootExecutionId, since }: ExecutionFilters & { since?: Date },
        after: CursorPayload | undefined,
        take: number,
    ): Promise<string[]> {
        const ofRule = ruleId ? Prisma.sql`AND e."ruleId" = ${ruleId}` : Prisma.empty;
        const inStatus = status ? Prisma.sql`AND ${STATUS_IS[status]}` : Prisma.empty;
        const ofCascade = rootExecutionId ? Prisma.sql`AND (e."rootExecutionId" = ${rootExecutionId} OR e."id" = ${rootExecutionId})` : Prisma.empty;
        const recent = since ? Prisma.sql`AND e."createdAt" >= ${since}` : Prisma.empty;
        const at = after ? new Date(after.k) : null;
        const older = after && at ? Prisma.sql`AND e."createdAt" <= ${at} AND (e."createdAt" < ${at} OR e."id" < ${after.id})` : Prisma.empty;
        const rows = await db.$queryRaw<Array<{ id: string }>>`
            SELECT e."id"
              FROM "pm"."PmAutomationExecution" e
             WHERE e."tenantId" = ${ctx.tenantId} ${inStatus} ${ofRule} ${ofCascade} ${recent} ${older} ${v.kind === 'GRANTED' ? seenBy(v.projectIds) : Prisma.empty}
             ORDER BY e."createdAt" DESC, e."id" DESC
             LIMIT ${take}`;
        return rows.map((r) => r.id);
    }

    /** The executions the caller sees made since `since`, the newest first, for the figures. */
    static async measuredSince(db: PrismaTx, ctx: Ctx, v: ProjectVisibility, since: Date, take: number): Promise<MeasuredExecution[]> {
        if (v.kind === 'GRANTED') {
            const ids = await AutomationExecutionRepository.pageIds(db, ctx, v, { since }, undefined, take);
            return ids.length === 0 ? [] : db.pmAutomationExecution.findMany({ where: { tenantId: ctx.tenantId, id: { in: ids } }, orderBy: keysetOrderBy(EXECUTION_ORDER), take: ids.length, select: measuredSelect });
        }
        return db.pmAutomationExecution.findMany({ where: { tenantId: ctx.tenantId, createdAt: { gte: since } }, orderBy: keysetOrderBy(EXECUTION_ORDER), take, select: measuredSelect });
    }

    /** A person's cancel of one that has not ended. */
    static async cancel(db: PrismaTx, ctx: Ctx, id: string, at: Date): Promise<boolean> {
        const { count } = await db.pmAutomationExecution.updateMany({
            where: { id, tenantId: ctx.tenantId, status: { in: ['PENDING', 'RUNNING'] } },
            data: { status: 'CANCELLED', failureReason: 'CANCELLED_BY_PERSON', finishedAt: at },
        });
        return count > 0;
    }

    /** RUNNING to its end. `false` when the watchdog or a person ended it meanwhile: that record stands. */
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

    /**
     * RUNNING executions begun before `before`, with their rule's timeout, the oldest first (the watchdog).
     *
     * Raw, as `pendingSince` is, for the status written as a literal (A41a): Prisma sends an enum as
     * `CAST($1::text AS …)`, which PostgreSQL does not fold while planning, so it cannot tell that the
     * partial index on the status answers, and reads every execution the workspace keeps.
     */
    static async runningSince(db: PrismaTx, ctx: Ctx, before: Date, take: number) {
        return db.$queryRaw<Array<{ id: string; startedAt: Date; triggeredBy: AutomationExecutionCause; timeoutMinutes: number | null }>>`
            SELECT e."id", e."startedAt", e."triggeredBy", r."timeoutMinutes"
              FROM "pm"."PmAutomationExecution" e
              JOIN "pm"."PmAutomationRule" r ON r."id" = e."ruleId" AND r."tenantId" = e."tenantId"
             WHERE e."tenantId" = ${ctx.tenantId} AND e."status" = 'RUNNING' AND e."startedAt" < ${before}
             ORDER BY e."startedAt", e."id"
             LIMIT ${take}`;
    }

    /** PENDING executions made before `before` that nobody claimed (the watchdog). */
    static async pendingSince(db: PrismaTx, ctx: Ctx, before: Date, take: number) {
        return db.$queryRaw<Array<{ id: string; triggeredBy: AutomationExecutionCause }>>`
            SELECT e."id", e."triggeredBy"
              FROM "pm"."PmAutomationExecution" e
             WHERE e."tenantId" = ${ctx.tenantId} AND e."status" = 'PENDING' AND e."createdAt" < ${before}
             ORDER BY e."createdAt", e."id"
             LIMIT ${take}`;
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
/**
 * How many work items an hour rules may hand to an agent, within the limits above
 * (launch gate H7). An execution costs next to nothing; one of these starts an
 * agent's run, which is paid for, and what sets a rule off may be a request from
 * somebody nobody knows. Nobody sets these.
 */
export const AUTOMATION_AGENT_LIMITS = { workspaceHourlyLimit: 60, ruleHourlyLimit: 20 } as const;

/** What an hour counts: every execution, or those that hand an item to an agent. */
export type AutomationCount = 'executions' | 'agents';
/** The key of a count: the workspace's (`ruleId` null) or a rule's. */
const scopeOf = (what: AutomationCount, ruleId: string | null) => `${what === 'agents' ? 'agents:' : ''}${ruleId === null ? 'workspace' : `rule:${ruleId}`}`;

const settingsSelect = { workspaceHourlyLimit: true, ruleHourlyLimit: true, version: true } satisfies Prisma.TenantAutomationSettingsSelect;

export class AutomationUsageRepository {
    /** The workspace's limits; no row is the defaults. */
    static async limits(db: PrismaTx, ctx: Ctx): Promise<{ workspaceHourlyLimit: number; ruleHourlyLimit: number }> {
        return (await AutomationUsageRepository.settings(db, ctx)) ?? AUTOMATION_DEFAULT_LIMITS;
    }

    /** The limits somebody has set, with their version. */
    static async settings(db: PrismaTx, ctx: Ctx) {
        return db.tenantAutomationSettings.findUnique({ where: { tenantId: ctx.tenantId }, select: settingsSelect });
    }

    /** Set them; the caller holds the workspace's rule lock and has compared the version. */
    static async saveSettings(db: PrismaTx, ctx: Ctx, limits: { workspaceHourlyLimit: number; ruleHourlyLimit: number }) {
        return db.tenantAutomationSettings.upsert({
            where: { tenantId: ctx.tenantId },
            create: { tenantId: ctx.tenantId, ...limits },
            update: { ...limits, version: { increment: 1 } },
            select: settingsSelect,
        });
    }

    /**
     * Count one execution against the hour, under each count's row lock: the
     * rule's first, so a rule at its own limit takes nothing from the
     * workspace's; then the workspace's, whose refusal gives the rule's back.
     * Answers which limit refused, or `null`.
     */
    static async count(db: PrismaTx, ctx: Ctx, what: AutomationCount, ruleId: string, hourStart: Date, limits: { workspaceHourlyLimit: number; ruleHourlyLimit: number }): Promise<'rule' | 'workspace' | null> {
        const scope = scopeOf(what, ruleId);
        if (!(await AutomationUsageRepository.take(db, ctx, scope, hourStart, limits.ruleHourlyLimit))) return 'rule';
        if (await AutomationUsageRepository.take(db, ctx, scopeOf(what, null), hourStart, limits.workspaceHourlyLimit)) return null;
        await db.$executeRaw`
            UPDATE "pm"."TenantAutomationUsage" SET "executionCount" = "executionCount" - 1
             WHERE "tenantId" = ${ctx.tenantId} AND "scope" = ${scope} AND "hourStart" = ${hourStart} AND "executionCount" > 0`;
        return 'workspace';
    }

    /** Claim the hour's one bell about a limit reached (its decision 622): `true` once per hour and count, so a flood of refusals tells people once. */
    static async claimLimitBell(db: PrismaTx, ctx: Ctx, what: AutomationCount, refusedBy: 'rule' | 'workspace', ruleId: string, hourStart: Date, at: Date): Promise<boolean> {
        const { count } = await db.tenantAutomationUsage.updateMany({
            where: { tenantId: ctx.tenantId, scope: scopeOf(what, refusedBy === 'rule' ? ruleId : null), hourStart, limitBellAt: null },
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

// ─── The review rounds a rule added a step to (its decision 627) ──────────

/** Written in the step's own transaction, under the item's lock, so two executions of one rule never both add. Never changed or deleted: who removes the step does not get it back in that round. */
export class AutomationReviewStepAdditionRepository {
    static async exists(db: PrismaTx, ctx: Ctx, ruleId: string, roundId: string): Promise<boolean> {
        const { tenantId } = ctx;
        return (await db.automationReviewStepAddition.findUnique({ where: { tenantId_ruleId_roundId: { tenantId, ruleId, roundId } }, select: { id: true } })) !== null;
    }

    static async record(db: PrismaTx, ctx: Ctx, ruleId: string, roundId: string, workItemId: string): Promise<void> {
        await db.automationReviewStepAddition.create({ data: { tenantId: ctx.tenantId, ruleId, roundId, workItemId } });
    }
}
