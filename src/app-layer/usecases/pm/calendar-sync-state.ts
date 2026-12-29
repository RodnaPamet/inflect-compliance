/**
 * What a provider's answer does to the connection a member's feed runs on
 * (Islestone module A18a; Islestone's `calendar-sync-run.ts` and
 * `calendar-read-back.ts`, sub-phases 3.3b and 3.3c, same licensor): a refused
 * token ends it, a deleted calendar stops it. Both are the connection's, so
 * Platform writes them (owner decision 856; the nightly deadline push shares it),
 * and the one run that found out audits it, as the workspace's system user, with
 * the provider's status and never its text. And what a member's removal does to
 * the feeds they had (`endCalendarOfRemovedMemberInTx`).
 */
import type { CalendarProvider } from '@prisma/client';

import { logEvent } from '@/app-layer/events/audit';
import type { IntegrationAuthError } from '@/app-layer/integrations/http-resilience';
import { PLATFORM_PROVIDER } from '@/app-layer/integrations/providers/pm-calendar/provider-name';
import { CalendarSyncRepository, type ConnectionRow } from '@/app-layer/repositories/pm/CalendarSyncRepository';
import type { RequestContext } from '@/app-layer/types';
import {
    type CalendarConnectionForFeed,
    calendarJobRun,
    dropModuleFeedInTx,
    letGoOfCalendarInTx,
    markConsentRevoked,
    recordOwnCalendarRemoved,
} from '@/app-layer/usecases/module-calendar';
import type { PrismaTx } from '@/lib/db-context';
import type { CalendarFeedId } from '@/lib/modules/calendar-feeds';
import { logger } from '@/lib/observability/logger';
import { isPmCalendarSyncOpen } from '@/lib/pm/calendar-sync/switch';
import type { CalendarConnectionStateName } from '@/lib/pm/calendar-sync/types';
import { runInPmContext } from '@/lib/pm/db-context';
import { readHeldModulesById } from '@/lib/server/module-grants.server';

/** The feed's name on the connection (`src/lib/modules/calendar-feeds.ts`). */
export const FEED: CalendarFeedId = 'PM_WORK_ITEMS';

/** A feed's run: the feed's row, and the connection it runs on. */
export interface FeedRef {
    id: string;
    userId: string;
    provider: CalendarProvider;
    credentialId: string | null;
}

/** What the member is told of their feed: its own state, and what its connection's says. */
export function feedStateOf(feed: Pick<ConnectionRow, 'state'>, connection: Pick<CalendarConnectionForFeed, 'standing'> | undefined): CalendarConnectionStateName {
    if (feed.state === 'DISCONNECTING' || connection?.standing === 'DISCONNECTING') return 'DISCONNECTING';
    if (!connection || connection.standing === 'ENDED' || connection.standing === 'MOVING') return 'REVOKED';
    return connection.standing === 'CALENDAR_REMOVED' ? 'CALENDAR_REMOVED' : 'CONNECTED';
}

/** A refused token: the connection ends, its token destroyed, and the feed waits for the member to connect again. */
export async function noteRevoked(sys: RequestContext, feed: FeedRef, err: IntegrationAuthError): Promise<void> {
    const provider = PLATFORM_PROVIDER[feed.provider];
    if (!(await markConsentRevoked({ tenantId: sys.tenantId, userId: feed.userId }, provider, err))) return;
    await runInPmContext(sys, (db) =>
        logEvent(db, sys, {
            action: 'CALENDAR_CONNECTION_REVOKED',
            entityType: 'UserCalendarConnection',
            entityId: feed.credentialId ?? feed.id,
            details: 'The calendar provider refused the connection; its token was destroyed',
            detailsJson: { category: 'status_change', entityName: 'UserCalendarConnection', fromStatus: 'CONNECTED', toStatus: 'REVOKED', reason: err.status === 400 ? 'GRANT_INVALID' : 'ACCESS_WITHDRAWN' },
            metadata: { provider: feed.provider, httpStatus: err.status },
        }),
    );
}

/**
 * The connection's calendar is gone (decision 232): nothing is pushed into it,
 * by any feed, until the person has it made again, and this feed's records go,
 * their events having gone with the calendar. The token stays.
 */
export async function noteCalendarRemoved(sys: RequestContext, feed: FeedRef, calendarId: string, now: Date = new Date()): Promise<void> {
    const identity = { tenantId: sys.tenantId, userId: feed.userId, provider: PLATFORM_PROVIDER[feed.provider] };
    const first = await recordOwnCalendarRemoved(calendarJobRun(sys.tenantId), identity, calendarId, now);
    await runInPmContext(sys, async (db) => {
        const dropped = await CalendarSyncRepository.forgetCalendar(db, sys, feed.id, calendarId);
        if (!first) return;
        await logEvent(db, sys, {
            action: 'CALENDAR_REMOVED_AT_PROVIDER',
            entityType: 'UserCalendarConnection',
            entityId: feed.credentialId ?? feed.id,
            details: 'The calendar Inflect made was deleted at the provider; nothing is pushed until the member recreates it or disconnects',
            detailsJson: { category: 'status_change', entityName: 'UserCalendarConnection', fromStatus: 'CONNECTED', toStatus: 'CALENDAR_REMOVED' },
            metadata: { provider: feed.provider, droppedEvents: dropped },
        });
    });
    logger.info('calendar removed at the provider', { component: 'pm-calendar-sync', tenantId: sys.tenantId, provider: feed.provider });
}

/** Whether a feed's events can still be taken out by its teardown: the deployment's switch open, the workspace holding PM. */
export async function teardownCanRun(tenantId: string): Promise<boolean> {
    return isPmCalendarSyncOpen() && (await readHeldModulesById(tenantId)).includes('PM');
}

/**
 * Feeds whose teardown cannot run leave their connections at once: their rows go, the
 * connection no longer waits for them, and the pushed events stay in the person's
 * calendar, which a connection lets go of when it ends. Answers how many stay. The caller
 * made the module's rows visible.
 */
export async function leaveCalendarsInTx(db: PrismaTx, ctx: RequestContext, feeds: readonly ConnectionRow[]): Promise<number> {
    let left = 0;
    for (const f of feeds) {
        // guardrail-allow: n+1 — at most two, one per provider.
        const stay = await CalendarSyncRepository.dropAll(db, ctx, f.id);
        left += stay;
        // guardrail-allow: n+1 — the same two.
        await CalendarSyncRepository.deleteFeed(db, ctx, f.id);
        if (!f.credentialId) continue;
        const at = { tenantId: ctx.tenantId, connectionId: f.credentialId };
        // guardrail-allow: n+1 — the same two.
        await dropModuleFeedInTx(db, { ...at, feed: FEED });
        // guardrail-allow: n+1 — the same two.
        if (stay > 0 && f.externalCalendarId) await letGoOfCalendarInTx(db, { ...at, calendarId: f.externalCalendarId });
    }
    return left;
}

/**
 * A removed member's feeds, inside Platform's removal (Islestone leaves them to
 * the next run, which tears down a member who left). Where the teardown can
 * still run, they move to DISCONNECTING and the dispatch takes their events out
 * within a quarter of an hour; Platform ends the connection after them. Where it
 * cannot, they leave their connections at once (`leaveCalendarsInTx`). The caller
 * made the module's rows visible.
 */
export async function endCalendarOfRemovedMemberInTx(db: PrismaTx, ctx: RequestContext, member: { userId: string; membershipId: string }): Promise<number> {
    const feeds = await CalendarSyncRepository.connectionsOfUser(db, ctx, member.userId);
    if (feeds.length === 0) return 0;
    const teardown = await teardownCanRun(ctx.tenantId);
    if (teardown) await CalendarSyncRepository.markDisconnecting(db, ctx, feeds.map((c) => c.id));
    else await leaveCalendarsInTx(db, ctx, feeds);
    await logEvent(db, ctx, {
        action: 'CALENDAR_CONNECTIONS_TORN_DOWN_ON_MEMBER_REMOVAL',
        entityType: 'TenantMembership',
        entityId: member.membershipId,
        details: `Took the work items out of ${feeds.length} calendar(s) of a removed member`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'CalendarConnection', operation: teardown ? 'updated' : 'deleted' },
        // The person, by id only (#5950).
        metadata: { targetUserId: member.userId, connectionCount: feeds.length, teardown },
    });
    return feeds.length;
}
