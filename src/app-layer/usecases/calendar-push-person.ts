/**
 * One person's compliance deadlines in their calendar, end to end: the nightly
 * push, the nightly retry of an unfinished disconnect, and the disconnect
 * itself (#5937 step 2; one connection for the whole product since owner
 * decisions 825 and 856).
 *
 * The pieces already existed and are not rebuilt here: what to push is
 * `generatePushableEvents` (the calendar's own aggregation, under the person's
 * live membership), what to change is `reconcileCalendarEvents`, applying it is
 * `sweepUserCalendar`, and stopping a connection whose consent is gone is
 * `runUserPushGuarded`. This module supplies what they were waiting for: a
 * token, a provider writer and a database-backed mapping store.
 *
 * ═══ THE TOKEN AND THE CALENDAR ═══
 *
 * `calendar-connection-session.ts`: read under a NON-bypass tenant context
 * (`calendarJobRun` in the job, `calendarRequestRun` on a request), because the
 * token column is sealed under the workspace's DEK and a bypass label would
 * hand back ciphertext; shared with the modules' feeds, whose events are in the
 * same calendar and are never this module's to count or remove.
 *
 * ═══ OUT OF THE PERSON'S FIRST CALENDAR ═══
 *
 * Until owner decision 856 the push wrote into the person's first calendar. The
 * records of those events name no calendar, and the first run after it takes
 * them out there. An Outlook connection then goes on in the calendar "Inflect".
 * A Google connection from that time cannot: its permission makes no calendar.
 * It ends (`MOVED_REASON`), and the page asks the person to connect again.
 * An event that cannot be removed there does not hold up the rest: its deadline
 * is not written a second time while the old event stands, every night tries
 * again, and a Google connection waits for it at most `DISCONNECT_RETRY_DAYS`.
 *
 * ═══ DISCONNECT: EVENTS FIRST, TOKEN AFTER ═══
 *
 * The pushed events are removed while there is still a token to reach them,
 * and only then is the token destroyed. Reversed, they would be stranded in the
 * person's calendar with nothing left to remove them. The connection is marked
 * as disconnecting first, every module's feed on it is told to take its events
 * out, and the deadlines are removed in the request. What is left (a provider
 * outage, a throttle, more events than one request removes, a feed still at
 * it) KEEPS the token; the nightly run retries the removals, and ends the
 * connection when they are done or after `DISCONNECT_RETRY_DAYS`, whichever is
 * first. What could not be removed stays recorded in the mapping table, and the
 * connection read reports how many (`undeletedEventCount`).
 *
 * @module usecases/calendar-push-person
 */
import type { RequestContext } from '../types';
import { logger } from '@/lib/observability/logger';
import { ConflictError, notFound } from '@/lib/errors/types';
import { isCalendarFeedId, loadCalendarFeed } from '@/lib/modules/calendar-feeds';
import { logEvent } from '../events/audit';
import type { Locale } from '@/lib/locale-constants';
import { CalendarGoneError, type CalendarAccessTokens } from '../integrations/providers/calendar/calendar-http';
import { createGoogleCalendarWriter } from '../integrations/providers/calendar/google-writer';
import { createGraphCalendarWriter } from '../integrations/providers/calendar/graph-writer';
import { IntegrationAuthError } from '../integrations/http-resilience';
import { deadlineKey, sweepUserCalendar, removeAllPushedEvents, type CalendarWriter } from './calendar-reconcile-sweep';
import { createPrismaMappingStore } from './calendar-mapping-store';
import type { generatePushableEvents } from './calendar-push-generate';
import {
    endConnectionIfUnused,
    ensureOwnCalendar,
    openCalendarConnection,
    ownCalendarFor,
    type CalendarConnectionInUse,
    type CalendarSessionDeps,
} from './calendar-connection-session';
import {
    calendarRequestRun,
    clearOwnCalendarRemoved,
    countRecordedDeadlines,
    DISCONNECTED_REASON,
    DISCONNECTED_WITH_REMAINDER_REASON,
    hasLeftWorkspace,
    markCalendarDisconnecting,
    mayHaveOwnCalendar,
    MOVED_REASON,
    recordOwnCalendarRemoved,
    revokeCalendarConnection,
    revokeCalendarConnectionForPush,
    setDeadlinesWanted,
    stampCalendarPushed,
    type CalendarConnectionIdentity,
    type CalendarProviderId,
    type CalendarTenantRun,
} from './user-calendar-connection';

/**
 * Provider calls one person's connection may make in one run. Writes for a
 * person are sequential, so this bounds a run's time per person as well as its
 * share of the provider's quota: a first push of a long backlog spreads over
 * several nights. Removals go first (`applyActions`), so the cap never holds a
 * removal behind new deadlines.
 */
export const PUSH_ACTIONS_PER_PERSON_PER_RUN = 50;

/**
 * Removals one disconnect REQUEST attempts before handing the rest to the
 * nightly run. The person is waiting on the answer; the nightly run is not.
 */
export const DISCONNECT_INLINE_REMOVALS = 25;

/**
 * Days a disconnect keeps its token while removals fail. After this the token
 * is destroyed anyway: a disconnect the person asked for must end, and an
 * event that has failed to delete for a week will not succeed on day eight.
 */
export const DISCONNECT_RETRY_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Test seams for the provider writers. Production passes none. */
export interface CalendarPushDeps extends CalendarSessionDeps {
    /** Replace the provider writer outright (unit tests of the orchestration). */
    writerFor?: (provider: CalendarProviderId, tokens: CalendarAccessTokens, calendarId: string | null) => CalendarWriter;
    /** Replace the generation (unit tests; production runs the real aggregation). */
    generate?: typeof generatePushableEvents;
}

/** The provider writer for a connection's calendar; null is the person's first one. */
export function buildCalendarWriter(
    provider: CalendarProviderId,
    tokens: CalendarAccessTokens,
    calendarId: string | null,
    deps: CalendarPushDeps = {},
): CalendarWriter {
    if (deps.writerFor) return deps.writerFor(provider, tokens, calendarId);
    return provider === 'google-calendar'
        ? createGoogleCalendarWriter({ tokens, calendarId, deps: deps.http })
        : createGraphCalendarWriter({ tokens, calendarId, deps: deps.http });
}

/** What a person's nightly run did. */
export type PersonPushResult =
    | { kind: 'skipped' }
    /**
     * Microsoft, with the workspace's organisation-wide consent withdrawn in
     * Inflect: nothing is sent, and the connection is kept so a re-grant
     * resumes it.
     */
    | { kind: 'consent-withdrawn' }
    /** The person deleted the calendar "Inflect": nothing is pushed until they ask for it again. */
    | { kind: 'calendar-removed' }
    /** Events were taken out of the person's first calendar; `finished` when none is left there. */
    | { kind: 'moving'; changed: boolean; deleted: number; remaining: number; finished: boolean }
    /** The deadlines are off: what was pushed is taken out, and nothing is added. */
    | { kind: 'deadlines-off'; changed: boolean; deleted: number; remaining: number }
    | {
          kind: 'pushed';
          changed: boolean;
          inserted: number;
          patched: number;
          deleted: number;
          deferred: number;
          failures: number;
      }
    | { kind: 'disconnect'; changed: boolean; deleted: number; remaining: number; finished: boolean };

/** Remove the deadlines recorded in the calendars this connection wrote to: the person's first one, then its own. */
async function removeDeadlines(
    connection: CalendarConnectionInUse,
    maxActions: number,
    deps: CalendarPushDeps,
): Promise<{ deleted: number; remaining: number }> {
    const { run, identity, tokens, calendarId } = connection;
    let deleted = 0;
    let remaining = 0;
    for (const place of calendarId === null ? [null] : [null, calendarId]) {
        const r = await removeAllPushedEvents({
            store: createPrismaMappingStore(run, identity, place, deps.now),
            writer: buildCalendarWriter(identity.provider, tokens, place, deps),
            maxActions: maxActions - deleted,
        });
        deleted += r.deleted;
        remaining += r.remaining;
    }
    return { deleted, remaining };
}

/**
 * One connection's nightly run, under the job's tenant context.
 *
 * Throws what the sweep throws for the CONNECTION (a refused token, a
 * throttle); the caller wraps it in `runUserPushGuarded`, which turns those
 * into a revoked or throttled outcome and keeps one person's failure out of
 * everybody else's run.
 */
export async function pushOneConnection(
    run: CalendarTenantRun,
    identity: CalendarConnectionIdentity,
    opts: { locale: Locale; publicOrigin: string | null },
    deps: CalendarPushDeps = {},
): Promise<PersonPushResult> {
    const now = deps.now ?? (() => new Date());
    if (await hasLeftWorkspace(run, identity)) await markCalendarDisconnecting(run, identity, now());
    const conn = await openCalendarConnection(run, identity, deps);
    if (!conn) return { kind: 'skipped' };

    // A disconnect's removals still run: they take the person's own events OUT
    // of their calendar, at their request. Everything else stops the moment the
    // workspace's Microsoft consent is withdrawn in Inflect (owner decision
    // 2026-11-25), not at Microsoft's next refusal of a refresh.
    if (conn.consentWithdrawn && !conn.disconnectRequestedAt) {
        logger.info('calendar push held: organisation consent withdrawn', {
            component: 'calendar-push',
            tenantId: identity.tenantId,
            provider: identity.provider,
        });
        return { kind: 'consent-withdrawn' };
    }

    if (conn.disconnectRequestedAt) return continueDisconnect(conn, conn.disconnectRequestedAt, now(), deps);

    // What the push wrote into the person's first calendar, before it had one of its own.
    const firstStore = createPrismaMappingStore(run, identity, null, now);
    const first = await removeAllPushedEvents({
        store: firstStore,
        writer: buildCalendarWriter(identity.provider, conn.tokens, null, deps),
        maxActions: PUSH_ACTIONS_PER_PERSON_PER_RUN,
    });
    const moving = { kind: 'moving', changed: first.deleted > 0, deleted: first.deleted, remaining: first.remaining, finished: false } as const;
    if (first.deferred > 0) return moving;
    if (!mayHaveOwnCalendar(identity.provider, conn)) {
        // Nothing has been pushed since the calendar moved, so the last push says since when it is tried.
        const since = conn.lastPushedAt?.getTime() ?? 0;
        if (first.remaining > 0 && now().getTime() - since < DISCONNECT_RETRY_DAYS * DAY_MS) return moving;
        await revokeCalendarConnectionForPush(run, identity, MOVED_REASON);
        logger.info('calendar connection ended: it has to be made again, for a calendar of its own', {
            component: 'calendar-push',
            tenantId: identity.tenantId,
            provider: identity.provider,
        });
        return { ...moving, changed: true, finished: true };
    }
    const elsewhere = new Set(first.remaining > 0 ? (await firstStore.list()).filter((m) => m.remoteEventId).map(deadlineKey) : []);

    if (conn.calendarRemovedAt && conn.deadlinesEnabled) return { kind: 'calendar-removed' };

    let calendarId = conn.calendarId;
    try {
        if (!conn.deadlinesEnabled) {
            const off = await removeDeadlines(conn, PUSH_ACTIONS_PER_PERSON_PER_RUN, deps);
            const end = await endConnectionIfUnused(run, identity, {}, deps);
            return { kind: 'deadlines-off', changed: off.deleted > 0 || end === 'ended', deleted: off.deleted, remaining: off.remaining };
        }

        // Asked every night: with nothing to write, no write would find out that the person deleted it.
        if (calendarId !== null && !(await ownCalendarFor(identity.provider, conn.tokens, deps).exists(calendarId))) throw new CalendarGoneError();
        calendarId = await ensureOwnCalendar(conn, deps);
        if (calendarId === null) return { kind: 'skipped' };
        const result = await sweepUserCalendar(
            { ...identity, locale: opts.locale, publicOrigin: opts.publicOrigin },
            {
                store: createPrismaMappingStore(run, identity, calendarId, now),
                writer: buildCalendarWriter(identity.provider, conn.tokens, calendarId, deps),
                now,
                maxActions: PUSH_ACTIONS_PER_PERSON_PER_RUN - first.deleted,
                elsewhere,
                generate: deps.generate,
            },
        );
        await stampCalendarPushed(run, identity, now());
        return {
            kind: 'pushed',
            changed: result.changed || first.deleted > 0,
            inserted: result.inserted,
            patched: result.patched,
            deleted: result.deleted + first.deleted,
            deferred: result.deferred,
            failures: result.pushFailures + result.deleteFailures + first.deleteFailures,
        };
    } catch (err) {
        if (!(err instanceof CalendarGoneError) || calendarId === null) throw err;
        // The provider said that the calendar is gone: the person deleted it.
        await recordOwnCalendarRemoved(run, identity, calendarId, now());
        logger.info('the calendar Inflect made was deleted at the provider', {
            component: 'calendar-push',
            tenantId: identity.tenantId,
            provider: identity.provider,
        });
        return { kind: 'calendar-removed' };
    }
}

/** The nightly retry of a disconnect: removals only, then the connection goes. */
async function continueDisconnect(
    conn: CalendarConnectionInUse,
    requestedAt: Date,
    now: Date,
    deps: CalendarPushDeps,
): Promise<PersonPushResult> {
    const { run, identity } = conn;
    const expired = now.getTime() - requestedAt.getTime() >= DISCONNECT_RETRY_DAYS * DAY_MS;
    let removal: { deleted: number; remaining: number };
    try {
        removal = await removeDeadlines(conn, PUSH_ACTIONS_PER_PERSON_PER_RUN, deps);
    } catch (err) {
        // A throttle or a refused token: the window decides. Inside it, try
        // again tomorrow (a refused token still revokes, via the guard).
        if (!expired) throw err;
        removal = { deleted: 0, remaining: -1 };
    }
    let finished = removal.remaining === 0 && (await endConnectionIfUnused(run, identity, { giveUp: expired }, deps)) === 'ended';
    if (!finished && expired) {
        // A removal that keeps failing, or a module's feed that never finished.
        finished = await revokeCalendarConnectionForPush(run, identity, DISCONNECTED_WITH_REMAINDER_REASON, { asked: true });
    }
    if (finished) {
        logger.info('calendar disconnect finished', {
            component: 'calendar-push',
            tenantId: identity.tenantId,
            provider: identity.provider,
            outcome: expired ? 'window-closed' : 'all-removed',
        });
    }
    return {
        kind: 'disconnect',
        changed: removal.deleted > 0 || finished,
        deleted: removal.deleted,
        remaining: Math.max(0, removal.remaining),
        finished,
    };
}

/** What a disconnect request answered. */
export type CalendarDisconnectResult =
    /** `left`: events of a module that this workspace has no more, which stay until the person deletes the calendar. */
    | { status: 'disconnected'; removed: number; left: number }
    | { status: 'disconnecting'; removed: number; remaining: number };

/**
 * A person disconnects their calendar: everything Inflect put there, the
 * modules' feeds included.
 *
 * Marked as disconnecting first; every module's feed on it is told to take its
 * events out; then the deadlines are removed, up to `DISCONNECT_INLINE_REMOVALS`
 * in the request. The connection ends at once when nothing is left, and
 * otherwise when the last removal is done: the module's own teardown, or the
 * nightly run. A refused token cannot remove anything, so it ends the
 * connection at once and the events stay recorded as not removed. A module the
 * workspace has no more cannot take its events out: they stay, and the person is
 * told (`left`). Audited either way.
 */
export async function disconnectCalendar(
    ctx: RequestContext,
    provider: CalendarProviderId,
    deps: CalendarPushDeps = {},
): Promise<CalendarDisconnectResult> {
    const now = deps.now ?? (() => new Date());
    const run = calendarRequestRun(ctx);
    const identity: CalendarConnectionIdentity = { tenantId: ctx.tenantId, userId: ctx.userId, provider };

    const conn = await openCalendarConnection(run, identity, deps);
    if (!conn) {
        // Already revoked (nothing can be removed without a token), or never
        // connected — the latter is the usecase's 404.
        await revokeCalendarConnection(ctx, provider, DISCONNECTED_REASON);
        await auditDisconnect(ctx, provider, { outcome: 'disconnected', removed: 0, remaining: 0 });
        return { status: 'disconnected', removed: 0, left: 0 };
    }

    await markCalendarDisconnecting(run, identity, now());
    let ofModules = 0;
    let left = 0;
    // Read after the mark: from then on no feed can be turned on.
    for (const feed of (await openCalendarConnection(run, identity, deps))?.moduleFeeds ?? []) {
        if (!isCalendarFeedId(feed)) continue;
        const stopped = await (await loadCalendarFeed(feed)).stop(ctx, provider);
        ofModules += stopped.removing;
        left += stopped.left;
    }

    let removed = 0;
    let remaining: number;
    try {
        const r = await removeDeadlines(conn, DISCONNECT_INLINE_REMOVALS, deps);
        removed = r.deleted;
        remaining = r.remaining;
    } catch (err) {
        if (err instanceof IntegrationAuthError) {
            // The token is refused: nothing can be removed with it, now or
            // later. End the connection; the events stay recorded.
            await revokeCalendarConnection(ctx, provider, DISCONNECTED_WITH_REMAINDER_REASON);
            await auditDisconnect(ctx, provider, { outcome: 'token-refused', removed: 0, remaining: -1 });
            return { status: 'disconnected', removed: 0, left };
        }
        // A throttle or an outage: marked, so the nightly run goes on.
        logger.warn('a disconnect left its removals for the nightly run', {
            component: 'calendar-push',
            tenantId: identity.tenantId,
            provider,
            err: err instanceof Error ? err : new Error(String(err)),
        });
        remaining = -1;
    }

    if (remaining === 0 && (await endConnectionIfUnused(run, identity, { leftBehind: left > 0 }, deps)) === 'ended') {
        await auditDisconnect(ctx, provider, { outcome: 'disconnected', removed, remaining: left });
        return { status: 'disconnected', removed, left };
    }

    const stillThere = (remaining < 0 ? await countRecordedDeadlines(run, identity) : remaining) + ofModules;
    await auditDisconnect(ctx, provider, { outcome: 'disconnecting', removed, remaining: stillThere });
    return { status: 'disconnecting', removed, remaining: stillThere };
}

/** What a person asks of their deadlines, or of the calendar, on a connection they have. */
export const CALENDAR_CONNECTION_CHANGES = ['deadlines_on', 'deadlines_off', 'recreate'] as const;
export type CalendarConnectionChange = (typeof CALENDAR_CONNECTION_CHANGES)[number];

/**
 * Change a live connection without signing in again:
 *
 *   - `deadlines_on`   the person connected for a module's feed and wants their
 *                      deadlines in the calendar too; the next nightly run pushes them;
 *   - `deadlines_off`  they go out of it, as many as a request removes now and the
 *                      rest in the nightly run; what a module put there stays, and
 *                      with nothing else on it the connection ends;
 *   - `recreate`       the person deleted the calendar and wants it back.
 */
export async function changeCalendarConnection(
    ctx: RequestContext,
    provider: CalendarProviderId,
    change: CalendarConnectionChange,
    deps: CalendarPushDeps = {},
): Promise<{ removed: number; remaining: number }> {
    const run = calendarRequestRun(ctx);
    const identity: CalendarConnectionIdentity = { tenantId: ctx.tenantId, userId: ctx.userId, provider };
    const conn = await openCalendarConnection(run, identity, deps);
    if (!conn) throw notFound('No calendar is connected for this provider.');

    const done = change === 'recreate' ? await clearOwnCalendarRemoved(run, identity) : await setDeadlinesWanted(run, identity, change === 'deadlines_on');
    if (!done) {
        throw new ConflictError(
            change === 'recreate' ? 'The calendar was not deleted; there is nothing to make again.' : 'This calendar is being disconnected.',
            { reason: 'CALENDAR_CONNECTION_STATE' },
        );
    }
    let result = { removed: 0, remaining: 0 };
    if (change === 'deadlines_off') {
        try {
            const r = await removeDeadlines(conn, DISCONNECT_INLINE_REMOVALS, deps);
            result = { removed: r.deleted, remaining: r.remaining };
            if (r.remaining === 0) await endConnectionIfUnused(run, identity, {}, deps);
        } catch (err) {
            // Off is off: the nightly run removes what is left, or ends a connection whose token is refused.
            logger.warn('turning the deadlines off left removals for the nightly run', { component: 'calendar-push', tenantId: ctx.tenantId, provider, err: err instanceof Error ? err : new Error(String(err)) });
            result = { removed: 0, remaining: await countRecordedDeadlines(run, identity) };
        }
    }
    await run(async (db) => {
        const summary = { deadlines_on: 'Compliance deadlines added to a calendar', deadlines_off: 'Compliance deadlines taken out of a calendar', recreate: 'Asked for the calendar at the provider again' }[change];
        await logEvent(db, ctx, {
            action: 'CALENDAR_CONNECTION_CHANGED',
            entityType: 'UserCalendarConnection',
            entityId: conn.connectionId,
            details: `${summary} (${provider})`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'UserCalendarConnection', operation: 'updated', summary: change },
            metadata: { provider, change, ...result },
        });
    });
    return result;
}

async function auditDisconnect(
    ctx: RequestContext,
    provider: CalendarProviderId,
    detail: { outcome: 'disconnected' | 'disconnecting' | 'token-refused'; removed: number; remaining: number },
): Promise<void> {
    await calendarRequestRun(ctx)(async (db) => {
        await logEvent(db, ctx, {
            action: 'CALENDAR_DISCONNECTED',
            entityType: 'User',
            entityId: ctx.userId,
            details: `Personal calendar disconnect (${provider}: ${detail.outcome})`,
            detailsJson: {
                category: 'access',
                operation: 'revoke',
                summary: `Personal calendar disconnect (${provider}: ${detail.outcome})`,
            },
            // Counts only: never a token, an event id or an event's title.
            metadata: { provider, outcome: detail.outcome, removed: detail.removed, remaining: detail.remaining },
        });
    });
}
