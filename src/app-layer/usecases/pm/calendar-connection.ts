/**
 * A member's work items in their own calendar (Islestone module A18a;
 * Islestone's `calendar-connection.ts`, sub-phase 3.3b, same licensor; its ADR
 * 0011 §5 to §8 and owner decisions 234 to 239), as a FEED of the one calendar
 * connection they have for the whole product (owner decisions 825 and 856).
 *
 * Everything is keyed off `ctx.userId`, never a user id in the request
 * (decision 235). Turning the feed on takes `pm_work_items.view` (Viewers
 * included, as a read-only feed), the workspace's switch (decision 234) and
 * Platform's answer on the provider (`providerStanding`). Where the member has
 * a live connection already, for their compliance deadlines, the feed is added
 * to it without signing in again; otherwise they are sent to the provider, and
 * Platform's callback stores the connection and turns the feed on through this
 * module's hook (`pmCalendarFeed`, `src/lib/modules/calendar-feeds.ts`).
 *
 * The consent, the token (sealed under the workspace's key, decision 238) and
 * the calendar "Inflect" (decision 228 asked for a calendar of its own) are the
 * connection's. The feed's events are removed before its row (decision 239), and
 * the connection ends with its last use. Every write is audited, without an id
 * of the person's calendar account.
 */
import type { CalendarProvider } from '@prisma/client';

import { logEvent } from '@/app-layer/events/audit';
import { PLATFORM_PROVIDER, pmProviderOf } from '@/app-layer/integrations/providers/pm-calendar/provider-name';
import { assertCanConnectCalendar, calendarFeedIsReadOnly } from '@/app-layer/policies/pm/calendar-sync';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { CalendarSyncRepository } from '@/app-layer/repositories/pm/CalendarSyncRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import {
    addModuleFeedInTx,
    type CalendarSignIn,
    changeCalendarConnection,
    readConnectionsForFeed,
    startCalendarSignIn,
} from '@/app-layer/usecases/module-calendar';
import { ConflictError, NotFoundError } from '@/lib/errors/types';
import type { CalendarFeedHook } from '@/lib/modules/calendar-feeds';
import { logger } from '@/lib/observability/logger';
import { isPmCalendarSyncOpen } from '@/lib/pm/calendar-sync/switch';
import { CALENDAR_PROVIDERS, CALENDAR_SYNC_ITEM_LIMIT, type CalendarConnectionAction, type MyCalendarSyncView, type ProviderUnavailableReason } from '@/lib/pm/calendar-sync/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { assertTenantHoldsModule } from '@/lib/server/module-grants.server';

import { enqueueConnectionSync, enqueueTeardowns } from './calendar-sync-enqueue';
import { syncWindow } from './calendar-sync-run';
import { providerRefusals, providerStanding } from './calendar-sync-settings';
import { FEED, feedStateOf, leaveCalendarsInTx, teardownCanRun } from './calendar-sync-state';
import { withPmRowsVisible } from './pm-rows-visible';
import { assertPmTakesWrites } from './policy';

function refuse(reason: ProviderUnavailableReason): never {
    if (reason === 'SYNC_OFF') throw new ConflictError('Calendar sync is off for this workspace. An Owner or Admin turns it on in Settings.', { reason: 'CALENDAR_SYNC_OFF' });
    if (reason === 'NOT_CONFIGURED') throw new ConflictError('This calendar provider is not available on this deployment.', { reason: 'PROVIDER_NOT_CONFIGURED' });
    throw new ConflictError("Your organisation's Microsoft administrator has not authorised calendar access yet. An Admin starts it in Settings.", { reason: 'MICROSOFT_NOT_AUTHORISED' });
}

const nameOf = (provider: CalendarProvider) => (provider === 'GOOGLE' ? 'Google' : 'Microsoft');

/** The member's own section: what may be connected, what is, and how many items the window holds. */
export async function getMyCalendarSync(ctx: RequestContext): Promise<MyCalendarSyncView> {
    await assertCanConnectCalendar(ctx);
    const refusals = await providerRefusals(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const settings = await CalendarSyncRepository.settings(db, ctx);
        const feeds = await CalendarSyncRepository.connectionsOfUser(db, ctx, ctx.userId);
        const connections = await readConnectionsForFeed(db, ctx);
        const syncEnabled = settings?.syncEnabled ?? false;
        const inWindow = feeds.length > 0 ? await WorkItemRepository.countAssignedForCalendarSync(db, ctx, v, ctx.userId, syncWindow()) : 0;
        const removed = await CalendarSyncRepository.removedInCalendarCounts(db, ctx, feeds.map((c) => c.id));
        return {
            syncEnabled,
            readOnly: calendarFeedIsReadOnly(ctx),
            providers: CALENDAR_PROVIDERS.map((provider) => {
                const unavailable: ProviderUnavailableReason | null = syncEnabled ? refusals[provider] : 'SYNC_OFF';
                const standing = connections.get(PLATFORM_PROVIDER[provider])?.standing;
                return {
                    provider,
                    offered: unavailable === null,
                    unavailable,
                    account: standing === 'LIVE' || standing === 'CALENDAR_REMOVED' ? 'CONNECTED' : standing === 'DISCONNECTING' || standing === 'MOVING' ? 'ENDING' : 'NONE',
                };
            }),
            connections: feeds.map((c) => ({
                provider: c.provider,
                state: feedStateOf(c, connections.get(PLATFORM_PROVIDER[c.provider])),
                connectedAt: c.connectedAt.toISOString(),
                lastSyncedAt: c.lastSyncedAt?.toISOString() ?? null,
                removedInCalendar: removed.get(c.id) ?? 0,
            })),
            items: { inWindow, limit: CALENDAR_SYNC_ITEM_LIMIT },
        };
    });
}

/** The switch and Platform's answer, asked at the start and again at the callback; and the member's feed and connection. */
async function connectable(ctx: RequestContext, provider: CalendarProvider) {
    const { syncEnabled, feed, connection } = await runInPmReadContext(ctx, async (db) => ({
        syncEnabled: (await CalendarSyncRepository.settings(db, ctx))?.syncEnabled ?? false,
        feed: await CalendarSyncRepository.connectionOfUser(db, ctx, ctx.userId, provider),
        connection: (await readConnectionsForFeed(db, ctx)).get(PLATFORM_PROVIDER[provider]),
    }));
    if (!syncEnabled) return refuse('SYNC_OFF');
    const standing = await providerStanding(ctx, provider);
    if (!standing.usable) return refuse(standing.reason);
    if (feed?.state === 'DISCONNECTING') {
        throw new ConflictError('Your events are still being removed from this calendar. Connect again in a few minutes.', { reason: 'CALENDAR_DISCONNECTING' });
    }
    return { feed, connection };
}

/** Turn the feed on, on the live connection named, and queue its first run. */
async function turnOn(ctx: RequestContext, provider: CalendarProvider, connectionId: string): Promise<void> {
    const feed = await runInPmContext(ctx, async (db) => {
        const before = await CalendarSyncRepository.connectionOfUser(db, ctx, ctx.userId, provider);
        const row = await CalendarSyncRepository.turnOn(db, ctx, { userId: ctx.userId, provider, credentialId: connectionId });
        if (!(await addModuleFeedInTx(db, { tenantId: ctx.tenantId, connectionId, feed: FEED }))) {
            // Ended, or being ended, since it was read: nothing would keep its token for the feed.
            throw new ConflictError('This calendar is being disconnected. Connect again in a few minutes.', { reason: 'CALENDAR_DISCONNECTING' });
        }
        await logEvent(db, ctx, {
            action: 'CALENDAR_CONNECTED',
            entityType: 'CalendarConnection',
            entityId: row.id,
            details: `Put their work items into a ${nameOf(provider)} calendar`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'CalendarConnection', operation: before ? 'updated' : 'created' },
            metadata: { provider, reconnected: Boolean(before) },
        });
        return row;
    });
    logger.info('calendar feed turned on', { component: 'pm-calendar-sync', tenantId: ctx.tenantId, provider });
    await enqueueConnectionSync(ctx.tenantId, [feed.id]);
}

/**
 * "Connect Google Calendar" / "Connect Outlook Calendar". With a live
 * connection the feed is turned on, on it, at once; without one the member goes
 * to the provider. A top-level navigation, so the CSP is unchanged.
 */
export async function startCalendarConnect(ctx: RequestContext, provider: CalendarProvider, origin: string): Promise<{ connected: true } | (CalendarSignIn & { connected: false })> {
    await assertCanConnectCalendar(ctx);
    const { connection } = await connectable(ctx, provider);
    if (connection?.standing === 'LIVE' || connection?.standing === 'CALENDAR_REMOVED') {
        // They deleted the calendar, and ask now for items in it: it is made again.
        if (connection.standing === 'CALENDAR_REMOVED') await changeCalendarConnection(ctx, PLATFORM_PROVIDER[provider], 'recreate');
        await turnOn(ctx, provider, connection.id);
        return { connected: true };
    }
    if (!ctx.tenantSlug) throw new ConflictError('The workspace could not be named.', { reason: 'NO_WORKSPACE_SLUG' });
    return { connected: false, ...(await startCalendarSignIn(ctx, { provider: PLATFORM_PROVIDER[provider], tenantSlug: ctx.tenantSlug, origin, feed: FEED })) };
}

/** The member's feed starts to be taken out: DISCONNECTING, its teardown queued. Null when it is not on. */
async function takeOut(ctx: RequestContext, provider: CalendarProvider): Promise<{ id: string } | null> {
    const feed = await runInPmContext(ctx, async (db) => {
        const row = await CalendarSyncRepository.connectionOfUser(db, ctx, ctx.userId, provider);
        if (row && row.state !== 'DISCONNECTING') {
            await CalendarSyncRepository.markDisconnecting(db, ctx, [row.id]);
            await logEvent(db, ctx, {
                action: 'CALENDAR_DISCONNECTED',
                entityType: 'CalendarConnection',
                entityId: row.id,
                details: `Took their work items out of a ${nameOf(provider)} calendar`,
                detailsJson: { category: 'status_change', entityName: 'CalendarConnection', fromStatus: row.state, toStatus: 'DISCONNECTING' },
                metadata: { provider },
            });
        }
        return row;
    });
    if (feed) await enqueueTeardowns(ctx.tenantId, [feed.id]);
    return feed;
}

/**
 * The feed leaves at once, its events staying in the calendar, where no teardown can run:
 * the workspace has the module no more, or the deployment closed calendar sync. The rows are
 * the module's whether or not the workspace still sees them. Answers how many events stay.
 */
async function leaveCalendar(ctx: RequestContext, provider: CalendarProvider): Promise<number> {
    return runInPmContext(ctx, (db) =>
        withPmRowsVisible(db, async () => {
            const feed = await CalendarSyncRepository.connectionOfUser(db, ctx, ctx.userId, provider);
            if (!feed) return 0;
            const left = await leaveCalendarsInTx(db, ctx, [feed]);
            await logEvent(db, ctx, {
                action: 'CALENDAR_DISCONNECTED',
                entityType: 'CalendarConnection',
                entityId: feed.id,
                details: `Took their work items off a ${nameOf(provider)} calendar connection; ${left} event(s) stay in it`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'CalendarConnection', operation: 'deleted' },
                metadata: { provider, left },
            });
            return left;
        }),
    );
}

/**
 * "Remove my work items" (decision 239): the feed moves to DISCONNECTING and the
 * teardown deletes its events, then its rows; the connection ends with it when
 * nothing else uses it (never revoked at Google, decision 236). Idempotent while
 * it runs.
 */
export async function disconnectCalendar(ctx: RequestContext, provider: CalendarProvider): Promise<{ state: 'DISCONNECTING' }> {
    await assertCanConnectCalendar(ctx);
    if (!(await takeOut(ctx, provider))) throw new NotFoundError('No calendar is connected for this provider.');
    return { state: 'DISCONNECTING' };
}

/**
 * What the member asks of a feed that is on (A18b; Islestone's decision 232):
 *
 *   - `resync` (CONNECTED): the events the member deleted in the calendar are
 *     pushed again, and the read starts over (Google's cursor cleared);
 *     everything else is as the next run finds it.
 *   - `recreate` (CALENDAR_REMOVED): the calendar is made again by the next run
 *     of whatever feed comes first, and every feed pushes into it.
 *
 * Both are audited and queue a run; neither calls a provider here. A feed in
 * another state is a 409 naming it; the workspace's switch and the provider are
 * asked as at connect.
 */
export async function actOnCalendarConnection(ctx: RequestContext, provider: CalendarProvider, action: CalendarConnectionAction): Promise<{ state: 'CONNECTED'; resynced: number }> {
    await assertCanConnectCalendar(ctx);
    const { feed, connection } = await connectable(ctx, provider);
    if (!feed) throw new NotFoundError('No calendar is connected for this provider.');
    const state = feedStateOf(feed, connection);
    const resync = action === 'resync';
    if (state !== (resync ? 'CONNECTED' : 'CALENDAR_REMOVED')) {
        const about = { reason: 'CALENDAR_CONNECTION_STATE', state };
        if (resync) throw new ConflictError('Only a connected calendar can be resynced.', about);
        throw new ConflictError('The calendar was not deleted; there is nothing to recreate.', about);
    }
    let resynced = 0;
    if (resync) {
        resynced = await runInPmContext(ctx, async (db) => {
            const dropped = await CalendarSyncRepository.dropRemovedInCalendar(db, ctx, feed.id);
            await CalendarSyncRepository.setCursor(db, ctx, feed.id, null);
            await logEvent(db, ctx, {
                action: 'CALENDAR_RESYNCED',
                entityType: 'CalendarConnection',
                entityId: feed.id,
                details: 'Asked to resync a calendar',
                detailsJson: { category: 'entity_lifecycle', entityName: 'CalendarConnection', operation: 'updated', summary: 'resync' },
                metadata: { provider, eventsPutBack: dropped },
            });
            return dropped;
        });
    } else {
        await changeCalendarConnection(ctx, PLATFORM_PROVIDER[provider], 'recreate');
    }
    await enqueueConnectionSync(ctx.tenantId, [feed.id]);
    return { state: 'CONNECTED', resynced };
}

/** The feed as Platform's calendar connection sees it (`src/lib/modules/calendar-feeds.ts`). */
export const pmCalendarFeed: CalendarFeedHook = {
    // The provider returns outside the workspace's tree, where the module gate does not sit: asked here,
    // before the code is exchanged and a calendar made that nothing would be written to.
    async assertMayTurnOn(ctx, provider) {
        if (!isPmCalendarSyncOpen()) throw new NotFoundError('Calendar sync is not available on this deployment.');
        await assertTenantHoldsModule(ctx, 'PM');
        assertPmTakesWrites(ctx);
        await assertCanConnectCalendar(ctx);
        await connectable(ctx, pmProviderOf(provider));
    },
    turnOn: (ctx, provider, connectionId) => turnOn(ctx, pmProviderOf(provider), connectionId),
    async stop(ctx, provider) {
        if (!(await teardownCanRun(ctx.tenantId))) return { removing: 0, left: await leaveCalendar(ctx, pmProviderOf(provider)) };
        const feed = await takeOut(ctx, pmProviderOf(provider));
        return { removing: feed ? await runInPmReadContext(ctx, (db) => CalendarSyncRepository.countSyncedEvents(db, ctx, feed.id)) : 0, left: 0 };
    },
    returnPath: (tenantSlug) => `/t/${encodeURIComponent(tenantSlug)}/pm/inbox/notification-preferences`,
};
