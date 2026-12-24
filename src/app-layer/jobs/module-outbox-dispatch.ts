/**
 * Publish committed module events to their consumer jobs (Inflect Business
 * P02.3b; contract D16 in `docs/inflect-business/module-contracts.md`).
 *
 * `appendModuleEvent` writes a `ModuleOutboxEvent` in the transaction of a
 * module's change, so a row here is an event whose change COMMITTED. This
 * job, every minute, turns committed rows into queued work:
 *
 *   claim (FOR UPDATE SKIP LOCKED) ─ held now? ─ enqueue(jobName, ids) ─ stamp publishedAt
 *                                  └ not held / read-only / no consumer ─ stamp heldBackAt + code
 *
 * Seven rules, each one careless edit from being undone:
 *
 *   - **Published once, while the module is held.** The claim and the stamp
 *     share one transaction holding the rows' locks, and the queue's job id is
 *     the event's (`module-event-<id>`), so two passes never publish one event
 *     and BullMQ drops a re-add. A consumer that runs before the stamp commits
 *     waits on the row lock in `consumeModuleEventInTx`, then sees it published.
 *   - **A held-back event is never published later.** An event of a workspace
 *     that did not hold the module when it was dispatched, or naming a job
 *     nothing consumes, is stamped `heldBackAt` with its code and kept as the
 *     record; re-granting the module does not replay what happened while it
 *     was withdrawn. The grant is read again when the consumer runs anyway
 *     (the executor registry's admission).
 *   - **A row written under newer module rules waits for a worker that knows
 *     them.** A row whose `policyRevision` is above this build's
 *     `MODULE_POLICY_REVISION` is neither published nor held back: a rolling
 *     deploy's newer dispatcher publishes it. It is counted on every pass.
 *   - **A row of a contract this build does not know waits too** (microservice
 *     enabler E1). A row naming a published contract (`eventName`) is claimed
 *     only when this build declares that contract at the row's version or
 *     above (`src/lib/modules/event-contracts.ts`); a newer contract, or one
 *     this build has never heard of, is left for a build that knows it and
 *     counted (`deferredNewerContract`). A row naming no contract, written
 *     before contracts were recorded, is published as before. The payload
 *     carries the contract's name and version, so the consumer, in this
 *     process or another, knows what it was handed.
 *   - **An uncertain effect is surfaced, not guessed.** A published event not
 *     consumed within an hour is counted (`stale_unconsumed`) and logged by id:
 *     its consumer failed for good, or the queue lost it. Nothing re-publishes
 *     it, because whether its effect happened is the consumer's to say.
 *   - **A held module's events wait, unstamped** (P13.2a). While a
 *     `ModuleDispatchHold` is open for the workspace and module (placed after
 *     a database restore), its events are neither published nor held back:
 *     they are published once the module's checks release the hold.
 *   - **Only consumed events are deleted**, after 30 days. A held-back event and
 *     a published one never consumed stay as the record of what did not happen.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { runJob } from '@/lib/observability/job-runner';
import { logger } from '@/lib/observability/logger';
import { recordModuleOutboxDispatch } from '@/lib/observability/integration-metrics';
import { MODULE_POLICY_REVISION, moduleOfJobName } from '@/lib/modules/gate';
import { moduleEventContracts } from '@/lib/modules/event-contracts';
import { readModuleAccessByTenantIds } from '@/lib/server/module-grants.server';
import type { ModuleEventJobPayload } from '../automation/module-outbox';

/** Rows one pass publishes or holds back. */
export const MODULE_OUTBOX_DISPATCH_LIMIT = 100;
/** A published event not consumed after this long is reported. */
export const MODULE_OUTBOX_STALE_AFTER_MS = 60 * 60_000;
/** Consumed events older than this are deleted. */
export const MODULE_OUTBOX_RETENTION_DAYS = 30;
/** Rows one pass deletes or reports, so a backlog never makes one pass unbounded. */
const SWEEP_LIMIT = 1_000;

/**
 * Why an event was held back. `MODULE_READ_ONLY` (P12.1b): the workspace still
 * reads the module, but its commercial term no longer admits work (a lapsed
 * trial, a payment past its grace, a suspension), so its events do nothing.
 * It is held back, not left waiting, so a read-only workspace's rows never fill
 * the oldest-first claim; and, like every hold-back, it is never replayed when
 * the term is restored.
 */
export const MODULE_OUTBOX_HOLD_BACK_CODES = ['UNKNOWN_JOB', 'MODULE_NOT_HELD', 'MODULE_READ_ONLY'] as const;
export type ModuleOutboxHoldBackCode = (typeof MODULE_OUTBOX_HOLD_BACK_CODES)[number];

export interface ModuleOutboxDispatchDeps {
    /** Whether a registered job of this name consumes module events. */
    isConsumer(jobName: string): Promise<boolean>;
    /** Queue the consumer job, with the event's own id as the job id. */
    publish(jobName: string, payload: ModuleEventJobPayload, jobId: string): Promise<void>;
}

export interface ModuleOutboxDispatchOptions {
    limit?: number;
    /** Restrict the pass to one workspace (an operator re-run). Default: every workspace. */
    tenantId?: string;
    now?: Date;
}

export interface ModuleOutboxDispatchResult {
    published: number;
    heldBack: number;
    /** Rows written under newer module rules than this build enforces. */
    deferredNewerPolicy: number;
    /** Rows naming a contract, or a contract version, this build does not know. */
    deferredNewerContract: number;
    /** Rows left for the next pass because the queue refused a publish. */
    publishFailed: number;
    staleUnconsumed: number;
    purged: number;
}

interface ClaimedRow {
    id: string;
    tenantId: string;
    module: string;
    jobName: string;
    entityType: string;
    entityId: string;
    policyRevision: number;
    eventName: string | null;
    eventVersion: number | null;
}

/**
 * The rows this build may publish, as SQL over `"eventName"` / `"eventVersion"`:
 * a row naming no contract, or a contract this build declares at the row's
 * version or above.
 */
function knownContractSql(): Prisma.Sql {
    const known = moduleEventContracts();
    if (known.length === 0) return Prisma.sql`"eventName" IS NULL`;
    const pairs = Prisma.join(known.map((c) => Prisma.sql`(${c.name}::text, ${c.version}::int)`));
    return Prisma.sql`("eventName" IS NULL OR EXISTS (
        SELECT 1 FROM (VALUES ${pairs}) AS known("name", "version")
         WHERE known."name" = "eventName" AND "eventVersion" <= known."version"))`;
}

/** The same rows' complement, as a Prisma filter over unpublished rows that name a contract. */
function unknownContractWhere(): Prisma.ModuleOutboxEventWhereInput {
    const known = moduleEventContracts();
    return {
        eventName: { not: null },
        NOT: { OR: known.map((c) => ({ eventName: c.name, eventVersion: { lte: c.version } })) },
    };
}

/** The queue job id of an event: colon-free, and the event's own. */
export function moduleEventJobId(outboxEventId: string): string {
    return `module-event-${outboxEventId}`;
}

const defaultDeps: ModuleOutboxDispatchDeps = {
    async isConsumer(jobName) {
        const [{ executorRegistry }, { JOB_DEFAULTS }] = await Promise.all([
            import('./executor-registry'),
            import('./types'),
        ]);
        return executorRegistry.has(jobName) && Object.prototype.hasOwnProperty.call(JOB_DEFAULTS, jobName);
    },
    async publish(jobName, payload, jobId) {
        const { enqueue } = await import('./queue');
        // `isConsumer` admitted the name; the payload is the module event shape
        // every module consumer declares.
        await enqueue(jobName as Parameters<typeof enqueue>[0], payload as never, { jobId });
    },
};

/** One pass: publish, hold back, report and purge. */
export async function dispatchModuleOutbox(
    options: ModuleOutboxDispatchOptions = {},
    deps: ModuleOutboxDispatchDeps = defaultDeps,
): Promise<ModuleOutboxDispatchResult> {
    const limit = options.limit ?? MODULE_OUTBOX_DISPATCH_LIMIT;
    const now = options.now ?? new Date();
    const tenantId = options.tenantId;
    const ofTenant = tenantId ? { tenantId } : {};
    const result: ModuleOutboxDispatchResult = {
        published: 0,
        heldBack: 0,
        deferredNewerPolicy: 0,
        deferredNewerContract: 0,
        publishFailed: 0,
        staleUnconsumed: 0,
        purged: 0,
    };

    await prisma.$transaction(
        async (tx) => {
            const rows = await tx.$queryRaw<ClaimedRow[]>`
                SELECT "id", "tenantId", "module"::text AS "module", "jobName",
                       "entityType", "entityId", "policyRevision", "eventName", "eventVersion"
                  FROM "ModuleOutboxEvent"
                 WHERE "publishedAt" IS NULL AND "heldBackAt" IS NULL
                   AND "policyRevision" <= ${MODULE_POLICY_REVISION}
                   AND ${knownContractSql()}
                   AND NOT EXISTS (
                       SELECT 1 FROM "ModuleDispatchHold" h
                        WHERE h."tenantId" = "ModuleOutboxEvent"."tenantId"
                          AND h."module" = "ModuleOutboxEvent"."module"
                          AND h."releasedAt" IS NULL)
                   ${tenantId ? Prisma.sql`AND "tenantId" = ${tenantId}` : Prisma.empty}
                 ORDER BY "createdAt" ASC
                 LIMIT ${limit}
                 FOR UPDATE SKIP LOCKED`;
            if (rows.length === 0) return;

            const access = await readModuleAccessByTenantIds(rows.map((r) => r.tenantId));
            const published: string[] = [];
            const heldBack: Record<ModuleOutboxHoldBackCode, string[]> = {
                UNKNOWN_JOB: [],
                MODULE_NOT_HELD: [],
                MODULE_READ_ONLY: [],
            };

            for (const [index, row] of rows.entries()) {
                const owner = moduleOfJobName(row.jobName);
                if (owner === null || owner !== row.module || !(await deps.isConsumer(row.jobName))) {
                    heldBack.UNKNOWN_JOB.push(row.id);
                    continue;
                }
                const ofWorkspace = access.get(row.tenantId);
                if (!ofWorkspace?.full.includes(owner)) {
                    heldBack[ofWorkspace?.readOnly.includes(owner) ? 'MODULE_READ_ONLY' : 'MODULE_NOT_HELD'].push(row.id);
                    continue;
                }
                try {
                    await deps.publish(
                        row.jobName,
                        {
                            tenantId: row.tenantId,
                            outboxEventId: row.id,
                            entityType: row.entityType,
                            entityId: row.entityId,
                            policyRevision: row.policyRevision,
                            ...(row.eventName !== null && row.eventVersion !== null
                                ? { eventName: row.eventName, eventVersion: row.eventVersion }
                                : {}),
                        },
                        moduleEventJobId(row.id),
                    );
                    published.push(row.id);
                } catch (err) {
                    // The queue is unreachable: stop here, stamp what reached it,
                    // and leave the rest for the next pass.
                    result.publishFailed = rows.length - index;
                    logger.warn('module outbox: publish failed, rest left for the next pass', {
                        component: 'job',
                        outboxEventId: row.id,
                        error: err instanceof Error ? err.message : String(err),
                    });
                    break;
                }
            }

            const unstamped = { publishedAt: null, heldBackAt: null } as const;
            if (published.length > 0) {
                await tx.moduleOutboxEvent.updateMany({
                    where: { id: { in: published }, ...unstamped },
                    data: { publishedAt: now },
                });
            }
            for (const code of MODULE_OUTBOX_HOLD_BACK_CODES) {
                if (heldBack[code].length === 0) continue;
                await tx.moduleOutboxEvent.updateMany({
                    where: { id: { in: heldBack[code] }, ...unstamped },
                    data: { heldBackAt: now, heldBackCode: code },
                });
                logger.info('module outbox: events held back', {
                    component: 'job',
                    code,
                    outboxEventIds: heldBack[code],
                });
            }
            result.published = published.length;
            result.heldBack = MODULE_OUTBOX_HOLD_BACK_CODES.reduce((sum, code) => sum + heldBack[code].length, 0);
        },
        { timeout: 30_000, maxWait: 10_000 },
    );

    result.deferredNewerPolicy = await prisma.moduleOutboxEvent.count({
        where: { ...ofTenant, publishedAt: null, heldBackAt: null, policyRevision: { gt: MODULE_POLICY_REVISION } },
    });
    result.deferredNewerContract = await prisma.moduleOutboxEvent.count({
        where: { ...ofTenant, publishedAt: null, heldBackAt: null, ...unknownContractWhere() },
    });

    const stale = await prisma.moduleOutboxEvent.findMany({
        where: {
            ...ofTenant,
            publishedAt: { lt: new Date(now.getTime() - MODULE_OUTBOX_STALE_AFTER_MS) },
            consumedAt: null,
        },
        select: { id: true, tenantId: true, jobName: true },
        orderBy: { publishedAt: 'asc' },
        take: SWEEP_LIMIT,
    });
    result.staleUnconsumed = stale.length;
    if (stale.length > 0) {
        logger.warn('module outbox: published events not consumed', {
            component: 'job',
            count: stale.length,
            outboxEventIds: stale.slice(0, 20).map((r) => r.id),
        });
    }

    const expired = await prisma.moduleOutboxEvent.findMany({
        where: { ...ofTenant, consumedAt: { lt: new Date(now.getTime() - MODULE_OUTBOX_RETENTION_DAYS * 86_400_000) } },
        select: { id: true },
        take: SWEEP_LIMIT,
    });
    if (expired.length > 0) {
        const deleted = await prisma.moduleOutboxEvent.deleteMany({
            where: { id: { in: expired.map((r) => r.id) }, consumedAt: { not: null } },
        });
        result.purged = deleted.count;
    }

    recordModuleOutboxDispatch(result);
    return result;
}

/** The scheduled entry point: `runJob` gives the pass its span, log context and Sentry report. */
export async function runModuleOutboxDispatch(
    options: ModuleOutboxDispatchOptions = {},
): Promise<ModuleOutboxDispatchResult> {
    return runJob('module-outbox-dispatch', async () => {
        const result = await dispatchModuleOutbox(options);
        logger.info('module outbox dispatched', {
            component: 'job',
            ...result,
            policyRevision: MODULE_POLICY_REVISION,
            tenantId: options.tenantId,
        });
        return result;
    }, { tenantId: options.tenantId });
}
