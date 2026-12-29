/**
 * A member's own calendar connection (Islestone module A18a; Islestone's
 * `calendar-connection.ts`, sub-phase 3.3b, same licensor; its ADR 0011 §5 to
 * §8 and owner decisions 234 to 239).
 *
 * Everything is keyed off `ctx.userId`, never a user id in the request
 * (decision 235). Connecting takes `pm_work_items.view` (Viewers included, as a
 * read-only feed), the workspace's switch (decision 234) and Platform's answer
 * on the provider: its sign-in app and, for Microsoft, the organisation's
 * consent (`providerStanding`). The OAuth round trip is outside sign-in:
 * PKCE, a sealed single-use state bound to the member and the workspace, the
 * calendar scope alone; it links no identity and reads no address.
 *
 * The token goes into the manifest column under the workspace's key (decision
 * 238), the dedicated "Islestone" calendar is created at connect (decision
 * 228), a disconnect removes the events before the token (decision 239), and
 * every write is audited, without an id of the person's calendar account.
 */
import type { CalendarProvider } from '@prisma/client';

import { logEvent } from '@/app-layer/events/audit';
import { CalendarCodeExchangeError, CalendarNoRefreshTokenError, createPkcePair } from '@/app-layer/integrations/providers/calendar/token';
import { providerRequests } from '@/app-layer/integrations/providers/pm-calendar/provider-http';
import { calendarAuthorizeUrl, calendarScopesOf, exchangeConnectCode, freshTokens, type CalendarToken } from '@/app-layer/integrations/providers/pm-calendar/token';
import { writerFor } from '@/app-layer/integrations/providers/pm-calendar/writer';
import { assertCanConnectCalendar, calendarFeedIsReadOnly } from '@/app-layer/policies/pm/calendar-sync';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { CalendarSyncRepository } from '@/app-layer/repositories/pm/CalendarSyncRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import { ConflictError, NotFoundError } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { CONNECT_STATE_COOKIE, newStateNonce, sealCalendarState } from '@/lib/pm/calendar-sync/oauth-state';
import { CALENDAR_PROVIDERS, CALENDAR_SYNC_ITEM_LIMIT, type CalendarConnectionAction, type MyCalendarSyncView, type ProviderUnavailableReason } from '@/lib/pm/calendar-sync/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { assertTenantHoldsModule } from '@/lib/server/module-grants.server';

import { enqueueConnectionSync, enqueueTeardowns } from './calendar-sync-enqueue';
import { syncWindow } from './calendar-sync-run';
import { providerRefusals, providerStanding } from './calendar-sync-settings';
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
        const connections = await CalendarSyncRepository.connectionsOfUser(db, ctx, ctx.userId);
        const syncEnabled = settings?.syncEnabled ?? false;
        const inWindow = connections.length > 0 ? await WorkItemRepository.countAssignedForCalendarSync(db, ctx, v, ctx.userId, syncWindow()) : 0;
        const removed = await CalendarSyncRepository.removedInCalendarCounts(db, ctx, connections.map((c) => c.id));
        return {
            syncEnabled,
            readOnly: calendarFeedIsReadOnly(ctx),
            providers: CALENDAR_PROVIDERS.map((provider) => {
                const unavailable: ProviderUnavailableReason | null = syncEnabled ? refusals[provider] : 'SYNC_OFF';
                return { provider, offered: unavailable === null, unavailable };
            }),
            connections: connections.map((c) => ({
                provider: c.provider,
                state: c.state,
                connectedAt: c.connectedAt.toISOString(),
                lastSyncedAt: c.lastSyncedAt?.toISOString() ?? null,
                revokedReason: c.revokedReason,
                removedInCalendar: removed.get(c.id) ?? 0,
            })),
            items: { inWindow, limit: CALENDAR_SYNC_ITEM_LIMIT },
        };
    });
}

/** The switch and Platform's answer, asked at the start and again at the callback; and the member's row. */
async function connectable(ctx: RequestContext, provider: CalendarProvider) {
    const { syncEnabled, existing } = await runInPmReadContext(ctx, async (db) => ({
        syncEnabled: (await CalendarSyncRepository.settings(db, ctx))?.syncEnabled ?? false,
        existing: await CalendarSyncRepository.connectionOfUser(db, ctx, ctx.userId, provider),
    }));
    if (!syncEnabled) return refuse('SYNC_OFF');
    const standing = await providerStanding(ctx, provider);
    if (!standing.usable) return refuse(standing.reason);
    if (existing?.state === 'DISCONNECTING') {
        throw new ConflictError('Your events are still being removed from this calendar. Connect again in a few minutes.', { reason: 'CALENDAR_DISCONNECTING' });
    }
    return { existing, entraTenantId: standing.entraTenantId };
}

/**
 * "Connect Google Calendar" / "Connect Outlook Calendar": the provider's
 * authorize URL (PKCE, the calendar scope alone) and the sealed state. The
 * browser navigates to it: a top-level navigation, so the CSP is unchanged.
 */
export async function startCalendarConnect(ctx: RequestContext, provider: CalendarProvider, redirectUri: string): Promise<{ authorizeUrl: string; stateCookie: { name: string; value: string } }> {
    await assertCanConnectCalendar(ctx);
    const { entraTenantId } = await connectable(ctx, provider);
    if (!ctx.tenantSlug) throw new ConflictError('The workspace could not be named.', { reason: 'NO_WORKSPACE_SLUG' });
    const nonce = newStateNonce();
    const { codeVerifier, codeChallenge } = createPkcePair();
    const authorizeUrl = calendarAuthorizeUrl({ provider, redirectUri, state: nonce, codeChallenge, entraTenantId });
    const value = sealCalendarState({ nonce, tenantSlug: ctx.tenantSlug, userId: ctx.userId, provider, verifier: codeVerifier });
    return { authorizeUrl, stateCookie: { name: CONNECT_STATE_COOKIE, value } };
}

export type ConnectOutcome = 'connected' | 'no_refresh_token' | 'refused';

/**
 * The callback's work, after the route checked the sealed state, its single
 * use and that its user is the session's: the module, the switch and the consent
 * asked again (any may have changed in the ten minutes), the code exchanged with
 * the verifier, the dedicated calendar created (or the earlier one reused on a
 * reconnect), the connection stored, the first run queued.
 */
export async function completeCalendarConnect(ctx: RequestContext, input: { provider: CalendarProvider; code: string; codeVerifier: string; redirectUri: string }): Promise<ConnectOutcome> {
    // The provider returns outside the workspace's tree, where the module gate does not sit: asked here,
    // before the code is exchanged and a calendar made that nothing would be written to.
    await assertTenantHoldsModule(ctx, 'PM');
    assertPmTakesWrites(ctx);
    await assertCanConnectCalendar(ctx);
    const { provider } = input;
    const { existing, entraTenantId } = await connectable(ctx, provider);

    let token: CalendarToken;
    try {
        token = await exchangeConnectCode({ provider, code: input.code, codeVerifier: input.codeVerifier, redirectUri: input.redirectUri, entraTenantId });
    } catch (err) {
        if (err instanceof CalendarNoRefreshTokenError) return 'no_refresh_token';
        // The provider refused the code or the credential; its own failure (a 5xx, no answer) is the route's `failed`.
        if (err instanceof CalendarCodeExchangeError && err.status !== null && err.status < 500) return 'refused';
        throw err;
    }

    const calendarId = existing?.externalCalendarId ?? (await writerFor(provider, providerRequests(provider, freshTokens(token))).createCalendar()).calendarId;
    const scopes = calendarScopesOf(provider);

    const connection = await runInPmContext(ctx, async (db) => {
        const row = await CalendarSyncRepository.upsertConnected(db, ctx, {
            userId: ctx.userId,
            provider,
            tokenEncrypted: JSON.stringify(token),
            scopesGranted: scopes,
            externalCalendarId: calendarId,
        });
        await logEvent(db, ctx, {
            action: 'CALENDAR_CONNECTED',
            entityType: 'CalendarConnection',
            entityId: row.id,
            details: `Connected a ${nameOf(provider)} calendar`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'CalendarConnection', operation: existing ? 'updated' : 'created' },
            metadata: { provider, scopeCount: scopes.length, reconnected: Boolean(existing) },
        });
        return row;
    });
    logger.info('calendar connected', { component: 'pm-calendar-sync', tenantId: ctx.tenantId, provider });
    await enqueueConnectionSync(ctx.tenantId, [connection.id]);
    return 'connected';
}

/**
 * "Disconnect" (decision 239): the member's own connection moves to
 * DISCONNECTING and the teardown deletes Islestone's events, then the empty
 * calendar, then the token (never revoked at Google, decision 236), then the
 * rows. Idempotent while it runs.
 */
export async function disconnectCalendar(ctx: RequestContext, provider: CalendarProvider): Promise<{ state: 'DISCONNECTING' }> {
    await assertCanConnectCalendar(ctx);
    const connection = await runInPmContext(ctx, async (db) => {
        const row = await CalendarSyncRepository.connectionOfUser(db, ctx, ctx.userId, provider);
        if (!row) throw new NotFoundError('No calendar is connected for this provider.');
        if (row.state !== 'DISCONNECTING') {
            await CalendarSyncRepository.markDisconnecting(db, ctx, [row.id]);
            await logEvent(db, ctx, {
                action: 'CALENDAR_DISCONNECTED',
                entityType: 'CalendarConnection',
                entityId: row.id,
                details: `Disconnected a ${nameOf(provider)} calendar`,
                detailsJson: { category: 'status_change', entityName: 'CalendarConnection', fromStatus: row.state, toStatus: 'DISCONNECTING' },
                metadata: { provider },
            });
        }
        return row;
    });
    await enqueueTeardowns(ctx.tenantId, [connection.id]);
    return { state: 'DISCONNECTING' };
}

/**
 * What the member asks of a connection (A18b; Islestone's decision 232), on
 * their own connection only:
 *
 *   - `resync` (a CONNECTED connection): the events the member deleted in the
 *     calendar are pushed again, and the read starts over (Google's cursor
 *     cleared); everything else is as the next run finds it.
 *   - `recreate` (a CALENDAR_REMOVED connection): back to CONNECTED with no
 *     calendar; the run makes a new "Islestone" calendar and pushes into it.
 *
 * Both are audited and queue a run; neither calls a provider here. A connection
 * in another state is a 409 naming it; the workspace's switch and the provider
 * are asked as at connect.
 */
export async function actOnCalendarConnection(ctx: RequestContext, provider: CalendarProvider, action: CalendarConnectionAction): Promise<{ state: 'CONNECTED'; resynced: number }> {
    await assertCanConnectCalendar(ctx);
    const { existing } = await connectable(ctx, provider);
    if (!existing) throw new NotFoundError('No calendar is connected for this provider.');
    const resync = action === 'resync';
    if (existing.state !== (resync ? 'CONNECTED' : 'CALENDAR_REMOVED')) {
        const about = { reason: 'CALENDAR_CONNECTION_STATE', state: existing.state };
        if (resync) throw new ConflictError('Only a connected calendar can be resynced.', about);
        throw new ConflictError('The Islestone calendar was not deleted; there is nothing to recreate.', about);
    }
    const resynced = await runInPmContext(ctx, async (db) => {
        let dropped = 0;
        if (resync) {
            dropped = await CalendarSyncRepository.dropRemovedInCalendar(db, ctx, existing.id);
            await CalendarSyncRepository.setCursor(db, ctx, existing.id, null);
        } else if ((await CalendarSyncRepository.markRecreating(db, ctx, existing.id)) === 0) {
            throw new ConflictError('The calendar could not be recreated: connect it again.', { reason: 'CALENDAR_CONNECTION_STATE', state: existing.state });
        }
        await logEvent(db, ctx, {
            action: resync ? 'CALENDAR_RESYNCED' : 'CALENDAR_RECREATED',
            entityType: 'CalendarConnection',
            entityId: existing.id,
            details: resync ? 'Asked to resync a calendar' : 'Asked to recreate the Islestone calendar',
            detailsJson: resync
                ? { category: 'entity_lifecycle', entityName: 'CalendarConnection', operation: 'updated', summary: 'resync' }
                : { category: 'status_change', entityName: 'CalendarConnection', fromStatus: 'CALENDAR_REMOVED', toStatus: 'CONNECTED' },
            metadata: { provider, ...(resync ? { eventsPutBack: dropped } : {}) },
        });
        return dropped;
    });
    await enqueueConnectionSync(ctx.tenantId, [existing.id]);
    return { state: 'CONNECTED', resynced };
}
