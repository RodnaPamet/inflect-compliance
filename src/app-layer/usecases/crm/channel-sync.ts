/**
 * Asking for a CRM channel connection to be read (Inflect Business P08.2,
 * P08.3).
 *
 * A mailbox is read into the inbox (`mail-sync.ts`), a calendar's busy times
 * into CRM (`calendar-sync.ts`). Either is asked for the same way: ONE event
 * in the module outbox per connection at a time, which the
 * `crm-channel-sync` job applies (`channel-sync-job.ts`) as the workspace's
 * system principal. The job's workspace comes from the outbox row, never
 * from a caller.
 *
 * A manager asks with `requestCrmChannelSync`. A calendar is also asked for
 * automatically when a booking reads it stale (`appendChannelSyncRequestInTx`,
 * from `calendar-sync.ts`), until it has failed
 * `CRM_CHANNEL_SYNC_RETRY_LIMIT` times in a row; a manager's request always
 * goes through, and a synchronisation that succeeds resets the count.
 *
 * This module imports neither synchronisation, so both can import it.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { appendModuleEvent } from '@/app-layer/automation/module-outbox';
import { ConflictError } from '@/lib/errors/types';
import { assertCrmChannelManager } from './policy';
import { readChannelConnection, toChannelConnectionView, type CrmChannelConnectionView } from './channel-connections';

/** The job that reads a connection, one outbox event per request. */
export const CRM_CHANNEL_SYNC_JOB = 'crm-channel-sync';
/** A request while an unapplied one is younger than this joins it. */
export const CRM_CHANNEL_SYNC_COALESCE_MS = 15 * 60_000;
/** Failures in a row after which a connection is no longer asked for automatically. */
export const CRM_CHANNEL_SYNC_RETRY_LIMIT = 5;

export interface CrmChannelSyncWaiting {
    /** False when an earlier request is still waiting to be applied; this one joined it. */
    requested: boolean;
    requestedAt: Date;
}

/**
 * Record one synchronisation request for a connection the caller has
 * already decided may be read, inside the caller's transaction: a request
 * while an earlier one waits (unapplied, not held back, less than 15
 * minutes old) joins it.
 */
export async function appendChannelSyncRequestInTx(
    db: PrismaTx,
    ctx: RequestContext,
    connectionId: string,
): Promise<CrmChannelSyncWaiting> {
    const waiting = await db.moduleOutboxEvent.findFirst({
        where: {
            tenantId: ctx.tenantId,
            jobName: CRM_CHANNEL_SYNC_JOB,
            entityType: 'CrmChannelConnection',
            entityId: connectionId,
            consumedAt: null,
            heldBackAt: null,
            createdAt: { gte: new Date(Date.now() - CRM_CHANNEL_SYNC_COALESCE_MS) },
        },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
    });
    if (waiting) return { requested: false, requestedAt: waiting.createdAt };
    await appendModuleEvent(db, ctx, {
        owner: 'CRM',
        jobName: CRM_CHANNEL_SYNC_JOB,
        entityType: 'CrmChannelConnection',
        entityId: connectionId,
    });
    return { requested: true, requestedAt: new Date() };
}

export interface CrmChannelSyncRequest extends CrmChannelSyncWaiting {
    connection: CrmChannelConnectionView;
}

/**
 * A manager asks for a mailbox or a calendar to be read, as described above.
 * A revoked or paused connection is refused.
 */
export async function requestCrmChannelSync(ctx: RequestContext, connectionId: string): Promise<CrmChannelSyncRequest> {
    await assertCrmChannelManager(ctx, connectionId);
    return runInTenantContext(ctx, async (db) => {
        await db.$queryRawUnsafe(
            'SELECT "id" FROM "CrmChannelConnection" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE',
            ctx.tenantId,
            connectionId,
        );
        const row = await readChannelConnection(db, ctx, connectionId);
        if (row.revokedAt) throw new ConflictError('This connection was revoked.', { reason: 'CRM_CHANNEL_CONNECTION_REVOKED' });
        if (row.syncPausedAt) {
            if (row.kind === 'CALENDAR') {
                throw new ConflictError('Synchronisation of this calendar is paused.', { reason: 'CRM_CHANNEL_SYNC_PAUSED' });
            }
            throw new ConflictError('Synchronisation of this mailbox is paused.', { reason: 'CRM_CHANNEL_SYNC_PAUSED' });
        }
        const waiting = await appendChannelSyncRequestInTx(db, ctx, connectionId);
        if (waiting.requested && row.kind === 'CALENDAR') {
            await logEvent(db, ctx, {
                action: 'CRM_CALENDAR_SYNC_REQUESTED',
                entityType: 'CrmChannelConnection',
                entityId: connectionId,
                details: 'Calendar synchronisation requested',
                detailsJson: { category: 'custom', event: 'crm_calendar_sync_requested' },
            });
        } else if (waiting.requested) {
            await logEvent(db, ctx, {
                action: 'CRM_MAILBOX_SYNC_REQUESTED',
                entityType: 'CrmChannelConnection',
                entityId: connectionId,
                details: 'Mailbox synchronisation requested',
                detailsJson: { category: 'custom', event: 'crm_mailbox_sync_requested' },
            });
        }
        return { ...waiting, connection: toChannelConnectionView(row) };
    });
}
