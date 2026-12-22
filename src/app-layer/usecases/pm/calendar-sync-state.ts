/**
 * What a provider's answer does to a connection (Islestone module A18a;
 * Islestone's `calendar-sync-run.ts` and `calendar-read-back.ts`, sub-phases
 * 3.3b and 3.3c, same licensor): a refused token ends it, a deleted calendar
 * stops it. Each is written once, audited as the workspace's system user, with
 * the provider's status and never its text. And what a member's removal does to
 * the connections they had (`endCalendarOfRemovedMemberInTx`).
 */
import type { CalendarProvider } from '@prisma/client';

import { logEvent } from '@/app-layer/events/audit';
import type { IntegrationAuthError } from '@/app-layer/integrations/http-resilience';
import { CalendarSyncRepository } from '@/app-layer/repositories/pm/CalendarSyncRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { logger } from '@/lib/observability/logger';
import { isPmCalendarSyncOpen } from '@/lib/pm/calendar-sync/switch';
import { runInPmContext } from '@/lib/pm/db-context';
import { readHeldModulesById } from '@/lib/server/module-grants.server';

interface ConnectionRef {
    id: string;
    provider: CalendarProvider;
}

/** A refused token: REVOKED, the token destroyed, its events waiting for a reconnect. */
export async function markRevoked(sys: RequestContext, connection: ConnectionRef, err: IntegrationAuthError): Promise<void> {
    const reason = err.status === 400 ? 'GRANT_INVALID' : 'ACCESS_WITHDRAWN';
    await runInPmContext(sys, async (db) => {
        const changed = await CalendarSyncRepository.markRevoked(db, sys, connection.id, reason);
        if (changed === 0) return;
        await CalendarSyncRepository.markAllPendingDelete(db, sys, connection.id);
        await logEvent(db, sys, {
            action: 'CALENDAR_CONNECTION_REVOKED',
            entityType: 'CalendarConnection',
            entityId: connection.id,
            details: 'The calendar provider refused the connection; its token was destroyed',
            detailsJson: { category: 'status_change', entityName: 'CalendarConnection', fromStatus: 'CONNECTED', toStatus: 'REVOKED', reason },
            metadata: { provider: connection.provider, httpStatus: err.status },
        });
    });
}

/**
 * The connection's calendar is gone (decision 232): CALENDAR_REMOVED, the rows
 * dropped (their events went with the calendar). The token stays, so the member
 * can have the calendar made again or disconnect.
 */
export async function markCalendarRemoved(sys: RequestContext, connection: ConnectionRef): Promise<void> {
    await runInPmContext(sys, async (db) => {
        const changed = await CalendarSyncRepository.markCalendarRemoved(db, sys, connection.id);
        if (changed === 0) return;
        const dropped = await CalendarSyncRepository.dropAll(db, sys, connection.id);
        await logEvent(db, sys, {
            action: 'CALENDAR_REMOVED_AT_PROVIDER',
            entityType: 'CalendarConnection',
            entityId: connection.id,
            details: 'The Islestone calendar was deleted at the provider; nothing is pushed until the member recreates it or disconnects',
            detailsJson: { category: 'status_change', entityName: 'CalendarConnection', fromStatus: 'CONNECTED', toStatus: 'CALENDAR_REMOVED' },
            metadata: { provider: connection.provider, droppedEvents: dropped },
        });
    });
    logger.info('calendar removed at the provider', { component: 'pm-calendar-sync', tenantId: sys.tenantId, provider: connection.provider });
}

/**
 * A removed member's calendar connections, inside Platform's removal (Islestone
 * leaves them to the next run, which tears down a member who left). Where the
 * teardown can still run (the deployment's switch open, the workspace holding
 * PM), they move to DISCONNECTING and the dispatch tears them down within a
 * quarter of an hour: their events first, then the token. Where it cannot, the
 * token goes at once with the rows, and the pushed events stay in the person's
 * calendar. The caller made the module's rows visible.
 */
export async function endCalendarOfRemovedMemberInTx(db: PrismaTx, ctx: RequestContext, member: { userId: string; membershipId: string }): Promise<number> {
    const connections = await CalendarSyncRepository.connectionsOfUser(db, ctx, member.userId);
    if (connections.length === 0) return 0;
    const teardown = isPmCalendarSyncOpen() && (await readHeldModulesById(ctx.tenantId)).includes('PM');
    if (teardown) await CalendarSyncRepository.markDisconnecting(db, ctx, connections.map((c) => c.id));
    else await CalendarSyncRepository.deleteOfUser(db, ctx, member.userId);
    await logEvent(db, ctx, {
        action: 'CALENDAR_CONNECTIONS_TORN_DOWN_ON_MEMBER_REMOVAL',
        entityType: 'TenantMembership',
        entityId: member.membershipId,
        details: `Disconnected ${connections.length} calendar(s) of a removed member`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'CalendarConnection', operation: teardown ? 'updated' : 'deleted' },
        // The person, by id only (#5950).
        metadata: { targetUserId: member.userId, connectionCount: connections.length, teardown },
    });
    return connections.length;
}
