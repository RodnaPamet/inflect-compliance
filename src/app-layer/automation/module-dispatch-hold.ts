/**
 * A module's outbound work held after a database restore (Inflect Business
 * P13.2a). Platform: any module can be held, and every module's work stops
 * the same three ways.
 *
 * A restore brings back a database from before the incident. The providers a
 * module talks to (a mailbox, a book, a marketing sink) were not restored: they
 * remember the lost timeline. Dispatching from the restored rows would send
 * again what was already sent, to people who were deleted or suppressed since.
 * So an operator places a hold right after the restore, before workers start,
 * and while it is open:
 *
 *   - the outbox dispatcher leaves the module's events of that workspace
 *     unpublished (`dispatchModuleOutbox`, a NOT EXISTS over this table);
 *   - every job of the module for that workspace is paused when it runs
 *     (`readModuleJobAdmission` refuses `DISPATCH_HELD`), and a paused job's
 *     event stays unconsumed;
 *   - the module's synchronous senders refuse (`assertModuleDispatchOpen`).
 *
 * The hold is released only by the module's own checks, run by a person
 * (CRM: `usecases/crm/restore-hold.ts`). Releasing re-publishes the module's
 * events that were published but never consumed, under a job id naming the
 * hold, because the queue may have lost their jobs with the restore and the
 * jobs paused during the hold did nothing. A consumer applies an event once
 * (`consumeModuleEventInTx`), so a job that did survive cannot apply it twice.
 *
 * Placed once, released once (trigger `module_dispatch_hold_one_way`): what a
 * hold says about the restore never changes, and `app_user` cannot insert or
 * delete one. Placement is an operator's act through the owning client.
 */
import { Prisma } from '@prisma/client';
import type { GrantedModule, ModuleDispatchHold } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError } from '@/lib/errors/types';
import { MODULE_POLICY_REVISION } from '@/lib/modules/gate';
import type { ModuleEventJobPayload } from './module-outbox';

type Db = PrismaTx;

/** Why a hold was placed. Only a restore, today; the database holds the same list. */
export const MODULE_DISPATCH_HOLD_REASONS = ['RESTORE'] as const;
export type ModuleDispatchHoldReason = (typeof MODULE_DISPATCH_HOLD_REASONS)[number];

/** The refusal code every sender gives while its module's dispatch is held. */
export const MODULE_DISPATCH_HELD = 'MODULE_DISPATCH_HELD' as const;

/** Unconsumed events one release re-publishes at most; more is reported, never silently dropped. */
export const MODULE_DISPATCH_REPUBLISH_LIMIT = 1_000;

/** The queue job id of an event re-published by a release: the event's own, plus the hold. */
export function republishedEventJobId(outboxEventId: string, holdId: string): string {
    return `module-event-${outboxEventId}-r${holdId}`;
}

/** The open hold of `module` in the workspace, or null. */
export async function readOpenModuleDispatchHold(
    db: Db,
    tenantId: string,
    module: GrantedModule,
): Promise<ModuleDispatchHold | null> {
    return db.moduleDispatchHold.findFirst({ where: { tenantId, module, releasedAt: null } });
}

/** Refuse a sender while `module` is held in the workspace (409, `MODULE_DISPATCH_HELD`). */
export async function assertModuleDispatchOpen(db: Db, tenantId: string, module: GrantedModule): Promise<void> {
    const hold = await db.moduleDispatchHold.findFirst({
        where: { tenantId, module, releasedAt: null },
        select: { id: true },
    });
    if (hold) {
        throw new ConflictError(
            'Sending is held while the workspace is checked after a restore.',
            { reason: MODULE_DISPATCH_HELD, holdId: hold.id },
        );
    }
}

export interface PlaceModuleDispatchHoldInput {
    tenantId: string;
    module: GrantedModule;
    reason: ModuleDispatchHoldReason;
    /** The instant the restored database reflects. */
    restoredFromAt: Date;
    /** What the module's release checks compare against: ids and lookup hashes, never a person's details. */
    manifest: Prisma.InputJsonValue;
    now: Date;
}

/**
 * Place a hold. The caller is the owning client inside the operator's
 * transaction. A workspace already held for the module is a 409.
 */
export async function placeModuleDispatchHoldInTx(db: Db, input: PlaceModuleDispatchHoldInput): Promise<ModuleDispatchHold> {
    if (input.restoredFromAt.getTime() > input.now.getTime()) {
        throw new ConflictError('A restore point is in the past.', { reason: 'MODULE_DISPATCH_RESTORE_POINT_FUTURE' });
    }
    try {
        return await db.moduleDispatchHold.create({
            data: {
                tenantId: input.tenantId,
                module: input.module,
                holdReason: input.reason,
                restoredFromAt: input.restoredFromAt,
                heldAt: input.now,
                manifestJson: input.manifest,
            },
        });
    } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
            throw new ConflictError('The workspace is already held for this module.', {
                reason: 'MODULE_DISPATCH_ALREADY_HELD',
            });
        }
        throw err;
    }
}

/** Record the last run of the module's checks on an open hold. The version moves. */
export async function recordModuleDispatchChecksInTx(
    db: Db,
    hold: Pick<ModuleDispatchHold, 'id' | 'version'>,
    checks: Prisma.InputJsonValue,
    now: Date,
): Promise<ModuleDispatchHold | null> {
    const updated = await db.moduleDispatchHold.updateMany({
        where: { id: hold.id, version: hold.version, releasedAt: null },
        data: { lastCheckedAt: now, lastChecksJson: checks, version: { increment: 1 } },
    });
    if (updated.count === 0) return null;
    return db.moduleDispatchHold.findUnique({ where: { id: hold.id } });
}

export interface ModuleEventToRepublish {
    readonly jobName: string;
    readonly jobId: string;
    readonly payload: ModuleEventJobPayload;
}

export interface ReleasedModuleDispatchHold {
    readonly hold: ModuleDispatchHold;
    readonly republish: readonly ModuleEventToRepublish[];
    /** Unconsumed events past the limit, left for an operator re-run. */
    readonly republishTruncated: boolean;
}

/**
 * Release an open hold, naming the version read, after the module's checks
 * passed (`checks` is what they found). Returns the events to re-publish once
 * the transaction commits; null when the hold moved or was already released.
 */
export async function releaseModuleDispatchHoldInTx(
    db: Db,
    input: {
        hold: Pick<ModuleDispatchHold, 'id' | 'version' | 'tenantId' | 'module'>;
        releasedByUserId: string;
        checks: Prisma.InputJsonValue;
        now: Date;
    },
): Promise<ReleasedModuleDispatchHold | null> {
    const { hold } = input;
    const events = await db.moduleOutboxEvent.findMany({
        where: {
            tenantId: hold.tenantId,
            module: hold.module,
            publishedAt: { not: null },
            consumedAt: null,
            policyRevision: { lte: MODULE_POLICY_REVISION },
        },
        select: {
            id: true,
            tenantId: true,
            jobName: true,
            entityType: true,
            entityId: true,
            policyRevision: true,
            eventName: true,
            eventVersion: true,
        },
        orderBy: { createdAt: 'asc' },
        take: MODULE_DISPATCH_REPUBLISH_LIMIT + 1,
    });
    const truncated = events.length > MODULE_DISPATCH_REPUBLISH_LIMIT;
    const chosen = events.slice(0, MODULE_DISPATCH_REPUBLISH_LIMIT);
    const updated = await db.moduleDispatchHold.updateMany({
        where: { id: hold.id, version: hold.version, releasedAt: null },
        data: {
            releasedAt: input.now,
            releasedByUserId: input.releasedByUserId,
            lastCheckedAt: input.now,
            lastChecksJson: input.checks,
            republishedEvents: chosen.length,
            version: { increment: 1 },
        },
    });
    if (updated.count === 0) return null;
    const released = await db.moduleDispatchHold.findUniqueOrThrow({ where: { id: hold.id } });
    return {
        hold: released,
        republishTruncated: truncated,
        republish: chosen.map((row) => ({
            jobName: row.jobName,
            jobId: republishedEventJobId(row.id, hold.id),
            payload: {
                tenantId: row.tenantId,
                outboxEventId: row.id,
                entityType: row.entityType,
                entityId: row.entityId,
                policyRevision: row.policyRevision,
                ...(row.eventName !== null && row.eventVersion !== null
                    ? { eventName: row.eventName, eventVersion: row.eventVersion }
                    : {}),
            },
        })),
    };
}

/**
 * Queue the released events, after the release committed. A queue that
 * refuses one stops the pass and says how many reached it: the rest stay
 * unconsumed and are reported by the dispatcher's stale sweep.
 */
export async function republishModuleEvents(
    events: readonly ModuleEventToRepublish[],
): Promise<{ queued: number; failed: number }> {
    if (events.length === 0) return { queued: 0, failed: 0 };
    const { enqueue } = await import('../jobs/queue');
    let queued = 0;
    for (const event of events) {
        try {
            await enqueue(event.jobName as Parameters<typeof enqueue>[0], event.payload as never, { jobId: event.jobId });
            queued += 1;
        } catch {
            return { queued, failed: events.length - queued };
        }
    }
    return { queued, failed: 0 };
}
