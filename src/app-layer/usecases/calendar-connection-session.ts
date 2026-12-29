/**
 * What the nightly deadline push and a module's calendar feed share when they
 * use a person's one calendar connection (owner decisions 825 and 856): its
 * tokens, the calendar "Inflect" at the provider, and its end.
 *
 * ═══ TWO JOBS, ONE TOKEN ═══
 *
 * The nightly push and a module's run may hold the same connection at the same
 * time. Microsoft issues a new refresh token with every refresh, and the old one
 * may be refused from then on. So a run asks the database before it refreshes
 * (the other may have done it), and once more when its refresh is refused:
 * only a refusal of the pair that is stored now says that consent is gone. The
 * other may be between its refresh and storing it, so at Microsoft the last
 * look waits `ROTATION_SETTLE_MS`.
 *
 * ═══ THE CONNECTION GOES WITH ITS LAST USE ═══
 *
 * `endConnectionIfUnused` is asked wherever something stops using the
 * connection: the deadlines turned off, a module's feed taken out, a
 * disconnect. The pushed events are gone by then, by the records of them; what
 * is left is the calendar, deleted only when nothing is in it and otherwise
 * left to the person, and then the token. Google's revocation endpoint is never
 * called: one app registration serves sign-in and the calendar, and revoking one
 * token may withdraw the person's whole grant, their other workspaces'
 * connections included.
 *
 * @module usecases/calendar-connection-session
 */
import { logger } from '@/lib/observability/logger';

import type { RequestContext } from '../types';
import { IntegrationAuthError } from '../integrations/http-resilience';
import type { CalendarAccessTokens, CalendarHttpDeps } from '../integrations/providers/calendar/calendar-http';
import { createOwnCalendar, type OwnCalendar } from '../integrations/providers/calendar/own-calendar';
import { calendarTokenIsCurrent, resolveCalendarAccessToken } from '../integrations/providers/calendar/token';
import {
    calendarRequestRun,
    claimUnusedConnection,
    countRecordedDeadlines,
    DISCONNECTED_REASON,
    DISCONNECTED_WITH_REMAINDER_REASON,
    persistCalendarTokenForPush,
    readCalendarConnectionForPush,
    readOwnCalendarId,
    readStoredCalendarToken,
    recordOwnCalendar,
    revokeCalendarConnectionForPush,
    saveCalendarConnection,
    type CalendarConnectionIdentity,
    type CalendarProviderId,
    type CalendarTenantRun,
    type CalendarTokenPayload,
    type LiveCalendarConnection,
} from './user-calendar-connection';

/** Test seams for the provider. Production passes none. */
export interface CalendarSessionDeps {
    http?: CalendarHttpDeps;
    refresh?: (provider: CalendarProviderId, refreshToken: string) => Promise<CalendarTokenPayload>;
    ownCalendarFor?: (provider: CalendarProviderId, tokens: CalendarAccessTokens) => OwnCalendar;
    now?: () => Date;
    /** So the wait for another run's rotation can be asserted without sleeping. */
    wait?: (ms: number) => Promise<void>;
}

/** How long a refused refresh waits for a pair another run may be storing. */
export const ROTATION_SETTLE_MS = 2_000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function ownCalendarFor(provider: CalendarProviderId, tokens: CalendarAccessTokens, deps: CalendarSessionDeps = {}): OwnCalendar {
    return deps.ownCalendarFor?.(provider, tokens) ?? createOwnCalendar(provider, { tokens, deps: deps.http });
}

/** The tokens of a pair just exchanged and not stored yet: used as they are, never refreshed. */
export function freshCalendarTokens(token: CalendarTokenPayload): CalendarAccessTokens {
    const use = async () => token.accessToken;
    return { current: use, refresh: use };
}

/**
 * The token a writer uses: valid now, refreshed when inside the skew, and
 * refreshed on demand after a 401. Every rotation is persisted BEFORE the new
 * token is handed out, and the supplier keeps the newest pair so a run that
 * refreshes twice never refreshes from a token the provider has retired.
 */
export function calendarAccessTokens(
    run: CalendarTenantRun,
    identity: CalendarConnectionIdentity,
    initial: CalendarTokenPayload,
    entraTenantId: string | undefined,
    deps: CalendarSessionDeps = {},
): CalendarAccessTokens {
    let token = initial;
    const now = () => (deps.now ? deps.now().getTime() : Date.now());

    const resolve = async (force: boolean) => {
        const { accessToken } = await resolveCalendarAccessToken(
            // An expiry in the past forces the refresh, whatever was recorded.
            force ? { ...token, expiresAt: 0 } : token,
            { provider: identity.provider, entraTenantId },
            {
                now,
                refresh: deps.refresh ? (rt) => deps.refresh!(identity.provider, rt) : undefined,
                persist: async (next) => {
                    await persistCalendarTokenForPush(run, identity, next);
                    token = next;
                },
            },
        );
        return accessToken;
    };

    /** Take over the pair that is stored now, if another run has rotated it since. */
    const adoptStored = async (): Promise<boolean> => {
        const stored = await readStoredCalendarToken(run, identity);
        if (!stored || stored.accessToken === token.accessToken) return false;
        token = stored;
        return true;
    };

    const refreshed = async (force: boolean) => {
        // Valid as another run left it: that run's refresh is this one's too.
        if (await adoptStored()) force = false;
        try {
            return await resolve(force);
        } catch (err) {
            if (!(err instanceof IntegrationAuthError)) throw err;
            if (await adoptStored()) return resolve(false);
            // Google keeps a refresh token through its refreshes: nothing is on its way.
            if (identity.provider !== 'outlook-calendar') throw err;
            await (deps.wait ?? sleep)(ROTATION_SETTLE_MS);
            if (!(await adoptStored())) throw err;
            return resolve(false);
        }
    };

    return {
        // Asked before every request: the database is asked only when the pair in hand has to be renewed.
        current: async () => (calendarTokenIsCurrent(token, now()) ? token.accessToken : refreshed(false)),
        refresh: () => refreshed(true),
    };
}

/** A live connection in use: what is stored of it, and what hands out its access token. Never the stored pair. */
export interface CalendarConnectionInUse extends Omit<LiveCalendarConnection, 'token'> {
    identity: CalendarConnectionIdentity;
    run: CalendarTenantRun;
    tokens: CalendarAccessTokens;
}

/** Open a live connection for a run. Null for one that has ended, or never was. */
export async function openCalendarConnection(
    run: CalendarTenantRun,
    identity: CalendarConnectionIdentity,
    deps: CalendarSessionDeps = {},
): Promise<CalendarConnectionInUse | null> {
    const connection = await readCalendarConnectionForPush(run, identity);
    if (!connection) return null;
    const { token, ...known } = connection;
    return { ...known, identity, run, tokens: calendarAccessTokens(run, identity, token, known.entraTenantId, deps) };
}

/**
 * The calendar everything goes into: the one recorded, or one made now. Null
 * when the connection ended, or the person deleted the calendar, meanwhile.
 *
 * Two runs may find none at the same time. Each makes one, the first to record
 * it wins, and the other deletes its own, empty one and uses the winner's.
 */
export async function ensureOwnCalendar(connection: CalendarConnectionInUse, deps: CalendarSessionDeps = {}): Promise<string | null> {
    if (connection.calendarId) return connection.calendarId;
    if (connection.calendarRemovedAt) return null;
    const { run, identity, tokens } = connection;
    const own = ownCalendarFor(identity.provider, tokens, deps);
    const made = await own.create();
    if (await recordOwnCalendar(run, identity, made)) return made;
    await own.deleteIfEmpty(made).catch((err: unknown) => {
        logger.warn('a second calendar could not be deleted', { component: 'calendar-connection', tenantId: identity.tenantId, provider: identity.provider, err: errorOf(err) });
    });
    return (await readCalendarConnectionForPush(run, identity))?.calendarId ?? null;
}

const errorOf = (err: unknown) => (err instanceof Error ? err : new Error(String(err)));

export type ConnectionEnd =
    /** The token is destroyed (now, or before). */
    | 'ended'
    /** A feed still uses it, a record of a pushed event is left, or the person has connected again. */
    | 'in-use'
    /** Nothing uses it, but the calendar could not be deleted yet; the nightly run tries again. */
    | 'pending';

/**
 * End the connection if nothing uses it any more: the empty calendar first,
 * while there is a token to delete it with, then the token.
 *
 * `giveUp` ends it whatever the calendar's deletion answers: a disconnect the
 * person asked for has to end (`DISCONNECT_RETRY_DAYS`). `leftBehind` says that
 * events of a module stay in the calendar, which is then not empty.
 */
export async function endConnectionIfUnused(
    run: CalendarTenantRun,
    identity: CalendarConnectionIdentity,
    opts: { giveUp?: boolean; leftBehind?: boolean } = {},
    deps: CalendarSessionDeps = {},
): Promise<ConnectionEnd> {
    const connection = await openCalendarConnection(run, identity, deps);
    if (!connection) return 'ended';
    if ((await countRecordedDeadlines(run, identity)) > 0) return 'in-use';
    if (!(await claimUnusedConnection(run, identity, deps.now?.() ?? new Date()))) return 'in-use';

    let calendar: string = 'none';
    if (connection.calendarId) {
        try {
            calendar = await ownCalendarFor(identity.provider, connection.tokens, deps).deleteIfEmpty(connection.calendarId);
        } catch (err) {
            // A refused token reaches nothing, now or later.
            if (!(err instanceof IntegrationAuthError) && !opts.giveUp) {
                logger.warn('the calendar could not be deleted yet', { component: 'calendar-connection', tenantId: identity.tenantId, provider: identity.provider, err: errorOf(err) });
                return 'pending';
            }
            calendar = 'unreachable';
        }
    }
    // A person who connected again meanwhile has taken the disconnect back: their new token stays.
    const reason = opts.leftBehind ? DISCONNECTED_WITH_REMAINDER_REASON : DISCONNECTED_REASON;
    if (!(await revokeCalendarConnectionForPush(run, identity, reason, { letGo: true, asked: true }))) return 'in-use';
    logger.info('calendar connection ended', { component: 'calendar-connection', tenantId: identity.tenantId, provider: identity.provider, calendar });
    return 'ended';
}

// ─── Coming back from the provider ───────────────────────────────────

/**
 * Store what the person just granted, with the calendar for it: the one that is
 * there from before, if their new token reaches it, or a new one. The calendar
 * comes first, so a permission that was not given (Google lets a person leave
 * one out) fails here, while they are present, and stores nothing.
 */
export async function connectCalendar(
    ctx: RequestContext,
    input: { provider: CalendarProviderId; token: CalendarTokenPayload; scopesGranted: string[]; feed: 'deadlines' | 'module' },
    deps: CalendarSessionDeps = {},
): Promise<{ connectionId: string }> {
    const run = calendarRequestRun(ctx);
    const own = ownCalendarFor(input.provider, freshCalendarTokens(input.token), deps);
    const known = await readOwnCalendarId(run, { tenantId: ctx.tenantId, userId: ctx.userId, provider: input.provider });
    // The token is seconds old: refused at that calendar, it is another account's.
    const reached = async (id: string) =>
        own.exists(id).catch((err: unknown) => {
            if (err instanceof IntegrationAuthError) return false;
            throw err;
        });
    const kept = known !== null && (await reached(known)) ? known : null;
    const calendarId = kept ?? (await own.create());
    try {
        const saved = await saveCalendarConnection(ctx, { ...input, externalCalendarId: calendarId });
        return { connectionId: saved.id };
    } catch (err) {
        // Nothing names the calendar just made: take it back.
        if (kept === null) await own.deleteIfEmpty(calendarId).catch(() => undefined);
        throw err;
    }
}
