/**
 * A person's one calendar connection for a workspace and a provider: their
 * consent, the token it gave, and the calendar "Inflect" that Inflect made in
 * their account.
 *
 * ═══ ONE CONNECTION, SEVERAL FEEDS (owner decisions 825 and 856) ═══
 *
 * What goes into the calendar comes from FEEDS: the person's own compliance
 * deadlines (`deadlinesEnabled`, the nightly push) and what a module puts there
 * (`moduleFeeds`, `src/lib/modules/calendar-feeds.ts`: the Islestone module's
 * work items). Each is the person's to turn on and off; the connection is
 * shared, and goes with the last of them (`calendar-connection-session.ts`,
 * `endConnectionIfUnused`). A module changes `moduleFeeds` in the transaction
 * that writes its own row, so the token is never destroyed while a module still
 * needs it to take something out.
 *
 * ═══ THE TOKEN IS ENCRYPTED BY THE MANIFEST, UNDER THE TENANT'S OWN KEY ═══
 *
 * `UserCalendarConnection.tokenEncrypted` is in `ENCRYPTED_FIELDS`, so the
 * Prisma encryption extension writes it as a `v2:` ciphertext under the
 * tenant's DEK and decrypts it on read. This module hands it PLAINTEXT JSON and
 * reads plaintext JSON back; it never calls `encryptField` itself.
 *
 * It used to. Until #5937 the usecase called `encryptField` explicitly, which
 * is the GLOBAL key (`v1:`), and the model was absent from the manifest, so
 * neither rotation sweep saw the column: a master-KEK rotation followed by
 * retiring `DATA_ENCRYPTION_KEY_PREVIOUS` would have left every stored calendar
 * token undecryptable, and a tenant-DEK rotation never touched it at all. Being
 * in the manifest is what puts it in both sweeps (`jobs/key-rotation.ts`
 * re-encrypts `v1:` values, `jobs/tenant-dek-rotation.ts` re-encrypts `v2:`).
 *
 * Rows written before the move are `v1:` and keep reading: the extension
 * dispatches per value on the envelope prefix. Each is rewritten `v2:` the next
 * time it is WRITTEN — a reconnect, or the push's first token refresh, which an
 * hour-long access token makes the first push run. No backfill is needed for
 * correctness, and until then a `v1:` row is still covered by the master-KEK
 * sweep. See docs/calendar-push-design.md.
 *
 * A READ must run where the tenant's DEK resolves: inside `runInTenantContext`
 * (a request) or `runInTenantJobContext` (a job, with a non-bypass source).
 * Under a bypass source the extension cannot decrypt a `v2:` value, and this
 * module refuses the ciphertext it would be handed rather than parse it.
 *
 * The whole OAuth payload is ONE ciphertext blob rather than three columns, so
 * a partial write cannot leave a refresh token stranded without the expiry that
 * says when to use it — the state that looks connected and silently never
 * refreshes.
 *
 * ═══ REVOKE KEEPS THE ROW ═══
 *
 * `revokeConnection` nulls the token and stamps `revokedAt`; it does not
 * delete. Two reasons, and the second is the one that bites:
 *
 *   - the settings surface can say "reconnect" rather than showing a blank
 *     slate that looks like the feature was never set up;
 *   - the row is the only local record that events were EVER pushed under this
 *     connection. Deleting it strands whatever is already sitting in the user's
 *     personal calendar, with nothing left to name it. C4's cleanup reads this
 *     row, so DISCONNECT MUST DELETE THE REMOTE EVENTS FIRST and drop the token
 *     after — the reverse order leaves events in a calendar we can no longer
 *     reach.
 *
 * @module usecases/user-calendar-connection
 */
import type { RequestContext } from '../types';
import { runInTenantContext, runInTenantJobContext, type PrismaTx } from '@/lib/db-context';
import { isEncryptedValue } from '@/lib/security/encryption';
import { badRequest, notFound, InternalError } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { logEvent } from '../events/audit';
import { GOOGLE_CALENDAR_SCOPES } from '../integrations/providers/calendar/token';

/** The providers a user may connect. */
export const CALENDAR_PROVIDERS = ['google-calendar', 'outlook-calendar'] as const;
export type CalendarProviderId = (typeof CALENDAR_PROVIDERS)[number];

export function isCalendarProviderId(id: string): id is CalendarProviderId {
    return (CALENDAR_PROVIDERS as readonly string[]).includes(id);
}

/** The decrypted shape stored in `tokenEncrypted`. */
export interface CalendarTokenPayload {
    accessToken: string;
    refreshToken: string;
    /** Unix seconds. */
    expiresAt: number;
}

export interface CalendarConnectionSummary {
    id: string;
    provider: CalendarProviderId;
    connectedAt: Date;
    revokedAt: Date | null;
    revokedReason: string | null;
    lastPushedAt: Date | null;
    scopesGranted: string[];
    /**
     * Set while a disconnect is still removing pushed events (#5937 step 2):
     * the token is kept until they are gone or the retry window closes.
     */
    disconnectRequestedAt: Date | null;
    /** The person deleted the calendar Inflect made; nothing is pushed until they ask for it again. */
    calendarRemovedAt: Date | null;
    /** The person's own compliance deadlines are wanted in the calendar. */
    deadlinesEnabled: boolean;
    /** The modules' feeds that have, or may still have, events in it. */
    moduleFeeds: string[];
    /**
     * Compliance deadlines pushed under this connection that are still recorded as
     * in the person's calendar. On a live connection that is just what has
     * been pushed. On a revoked or disconnecting one it is what a disconnect
     * could not (yet) remove — the events the person may have to delete by
     * hand, which the Connect control (step 4) tells them about.
     */
    undeletedEventCount: number;
}

/**
 * Revocation reasons that a surface reads back (`calendar-connectability.ts`).
 * Fixed phrases, never a provider's body.
 */
export const DISCONNECTED_REASON = 'disconnected by user';
export const DISCONNECTED_WITH_REMAINDER_REASON =
    'disconnected by user; some events could not be removed from the calendar';
/**
 * A Google connection from before owner decision 856 holds the permission for
 * the events of every calendar and none to make one. Its events are taken out
 * of the person's first calendar, then it ends with this: they connect again,
 * and are asked for the narrow permission.
 */
export const MOVED_REASON = 'Inflect now keeps a calendar of its own. Connect again to resume.';

const ENDED_BY_PERSON: ReadonlySet<string> = new Set([DISCONNECTED_REASON, DISCONNECTED_WITH_REMAINDER_REASON]);

/** Whether a revoked connection was ended by the person, rather than by the provider or by a move. */
export function endedByPerson(connection: { revokedAt: Date | null; revokedReason: string | null }): boolean {
    return connection.revokedAt !== null && connection.revokedReason !== null && ENDED_BY_PERSON.has(connection.revokedReason);
}

/**
 * Store (or replace) a user's consent, with the calendar that was made for it.
 *
 * Keyed on (tenantId, userId, provider) via upsert, so re-consenting REPLACES
 * rather than accumulating. A second row for the same triple would mean two
 * tokens, one of which nothing refreshes and nothing revokes.
 *
 * Re-consent also clears `revokedAt` and `revokedReason` — reconnecting after a
 * revocation is the entire remedy the settings surface offers, and leaving the
 * stamp set would keep showing the user an error they have already fixed.
 *
 * `feed` says what the person connected for: their deadlines, or a module's
 * feed, whose module turns it on itself once this has committed. A connection
 * made for a module's feed alone leaves the deadlines off; one that is renewed
 * keeps what was on.
 *
 * Records of events the new token cannot reach go: those in another calendar
 * than this one (it was deleted, or the person signed in to another account),
 * and on Google those in the person's first calendar, which the permission asked
 * for since owner decision 856 does not cover.
 */
export async function saveCalendarConnection(
    ctx: RequestContext,
    input: {
        provider: CalendarProviderId;
        token: CalendarTokenPayload;
        scopesGranted: string[];
        /** The calendar Inflect made at the provider (`own-calendar.ts`). */
        externalCalendarId: string;
        feed: 'deadlines' | 'module';
    },
): Promise<Omit<CalendarConnectionSummary, 'undeletedEventCount'>> {
    if (!isCalendarProviderId(input.provider)) {
        throw badRequest(`Unknown calendar provider: ${input.provider}`);
    }
    if (!input.token.refreshToken) {
        // Without one the connection works until the first expiry and then dies
        // silently overnight. Fail at consent, where the user is present and
        // can re-run it, rather than at 04:00 in a job nobody is watching.
        throw badRequest('Calendar consent did not return a refresh token — reconnect and grant offline access');
    }

    // Plaintext here; the encryption extension seals it under the tenant DEK on
    // the write (see the module note). The column name predates the move.
    const tokenEncrypted = JSON.stringify(input.token);
    const owner = { tenantId: ctx.tenantId, userId: ctx.userId, provider: input.provider };

    return runInTenantContext(ctx, async (db) => {
        const before = await db.userCalendarConnection.findUnique({
            where: { tenantId_userId_provider: owner },
            select: { revokedAt: true, revokedReason: true, deadlinesEnabled: true },
        });
        const deadlinesEnabled =
            input.feed === 'deadlines' || (before !== null && !endedByPerson(before) && before.deadlinesEnabled);
        await db.userCalendarEventMapping.deleteMany({
            where: {
                ...owner,
                OR: [
                    { externalCalendarId: { not: input.externalCalendarId } },
                    ...(input.provider === 'google-calendar' ? [{ externalCalendarId: null }] : []),
                ],
            },
        });
        const row = await db.userCalendarConnection.upsert({
            where: { tenantId_userId_provider: owner },
            create: {
                ...owner,
                tokenEncrypted,
                scopesGranted: input.scopesGranted,
                externalCalendarId: input.externalCalendarId,
                deadlinesEnabled,
            },
            update: {
                tokenEncrypted,
                scopesGranted: input.scopesGranted,
                externalCalendarId: input.externalCalendarId,
                calendarRemovedAt: null,
                deadlinesEnabled,
                revokedAt: null,
                revokedReason: null,
                // A reconnect ends a disconnect that was still removing events:
                // the person wants the calendar back, and the next push
                // reconciles whatever is left against the mapping table.
                disconnectRequestedAt: null,
            },
        });
        logger.info('calendar connection saved', {
            component: 'user-calendar-connection',
            tenantId: ctx.tenantId,
            provider: input.provider,
            // NEVER the token, the scopes' values, or the user's email.
            scopeCount: input.scopesGranted.length,
        });
        await logEvent(db, ctx, {
            action: 'CALENDAR_CONNECTED',
            entityType: 'UserCalendarConnection',
            entityId: row.id,
            details: `Personal calendar connected (${input.provider})`,
            detailsJson: {
                category: 'access',
                operation: 'grant',
                summary: `Personal calendar connected (${input.provider})`,
            },
            // The provider and how many scopes were granted. Never the token,
            // the code, or the scope values.
            metadata: { provider: input.provider, scopeCount: input.scopesGranted.length, feed: input.feed },
        });
        return toSummary(row);
    });
}

/**
 * Mark a connection revoked and DESTROY the stored token.
 *
 * The token is overwritten with an empty string rather than left in place: once
 * consent is gone the ciphertext is a credential we can no longer use and no
 * longer need, and keeping it only widens what a database compromise yields.
 *
 * The ROW survives — see the module note. Callers doing a user-initiated
 * disconnect must delete the pushed remote events BEFORE calling this.
 */
export async function revokeCalendarConnection(
    ctx: RequestContext,
    provider: CalendarProviderId,
    reason: string,
): Promise<void> {
    await runInTenantContext(ctx, async (db) => {
        const count = await revokeIn(db, { tenantId: ctx.tenantId, userId: ctx.userId, provider }, reason);
        if (count === 0) throw notFound('No calendar connection to revoke');
    });
}

/** The one write that revokes: token destroyed, row kept, disconnect state cleared. */
async function revokeIn(
    db: PrismaTx,
    identity: CalendarConnectionIdentity,
    reason: string,
    opts: { liveOnly?: boolean; letGo?: boolean; asked?: boolean } = {},
): Promise<number> {
    const res = await db.userCalendarConnection.updateMany({
        where: { ...identityOf(identity), ...(opts.liveOnly ? { revokedAt: null } : {}), ...(opts.asked ? { disconnectRequestedAt: { not: null } } : {}) },
        data: {
            revokedAt: new Date(),
            revokedReason: reason.slice(0, 200),
            tokenEncrypted: '',
            disconnectRequestedAt: null,
            ...(opts.letGo ? { externalCalendarId: null } : {}),
        },
    });
    if (res.count > 0) {
        logger.info('calendar connection revoked', {
            component: 'user-calendar-connection',
            tenantId: identity.tenantId,
            provider: identity.provider,
            reason: reason.slice(0, 200),
        });
    }
    return res.count;
}

// ─── The push path (#5937 step 2) ─────────────────────────────────────

/** One person's connection to one provider, as the push job names it. */
export interface CalendarConnectionIdentity {
    tenantId: string;
    userId: string;
    provider: CalendarProviderId;
}

/** The three columns alone: what a caller hands over may carry more. */
function identityOf(identity: CalendarConnectionIdentity) {
    return { tenantId: identity.tenantId, userId: identity.userId, provider: identity.provider };
}

/** The push job's own name: never a KEK-bypass label, so the tenant DEK resolves. */
export const CALENDAR_PUSH_JOB_SOURCE = 'calendar-push';

/**
 * Where a push-path read or write runs. The nightly job has no request, so it
 * binds the tenant with `runInTenantJobContext` under its OWN name — a bypass
 * label (`'job'`) would turn the tenant DEK off and the token read would come
 * back as ciphertext, which `parseStoredToken` refuses. A disconnect arrives in
 * a request and runs in the person's own `runInTenantContext`.
 */
export type CalendarTenantRun = <T>(callback: (db: PrismaTx) => Promise<T>) => Promise<T>;

export function calendarJobRun(tenantId: string): CalendarTenantRun {
    return (callback) => runInTenantJobContext({ tenantId, source: CALENDAR_PUSH_JOB_SOURCE }, callback);
}

export function calendarRequestRun(ctx: RequestContext): CalendarTenantRun {
    return (callback) => runInTenantContext(ctx, callback);
}

/**
 * A live connection's token, its disconnect state, and — for Microsoft — the
 * directory its token was issued in. Null for a revoked or absent connection.
 *
 * The directory is the workspace's recorded admin consent
 * (`TenantCalendarConsent.externalTenantId`), the authority the connect flow
 * sent the person to. A refresh must go to the SAME authority; sending it to
 * the deployment's own directory would be refused as `invalid_grant` and read
 * as a withdrawn consent. It is read whether or not Inflect's record of the
 * consent has since been withdrawn, because a disconnect still needs the
 * authority to remove the events it pushed; `consentWithdrawn` reports the
 * record, and the nightly push stops on it.
 */
export interface LiveCalendarConnection {
    connectionId: string;
    token: CalendarTokenPayload;
    /** What the provider granted, as its redirect named it. */
    scopesGranted: string[];
    /** The calendar Inflect made. Null: none yet, or the person deleted it (`calendarRemovedAt`). */
    calendarId: string | null;
    calendarRemovedAt: Date | null;
    deadlinesEnabled: boolean;
    moduleFeeds: string[];
    disconnectRequestedAt: Date | null;
    lastPushedAt: Date | null;
    entraTenantId: string | undefined;
    /**
     * Microsoft only: the workspace's organisation-wide consent is not in
     * force in Inflect's own record (withdrawn, or never recorded). The push
     * stops at once on it (owner decision 2026-11-25) rather than waiting for
     * Microsoft to refuse the next refresh. Always false for Google.
     */
    consentWithdrawn: boolean;
}

export async function readCalendarConnectionForPush(
    run: CalendarTenantRun,
    identity: CalendarConnectionIdentity,
): Promise<LiveCalendarConnection | null> {
    return run(async (db) => {
        const row = await db.userCalendarConnection.findUnique({
            where: {
                tenantId_userId_provider: {
                    tenantId: identity.tenantId,
                    userId: identity.userId,
                    provider: identity.provider,
                },
            },
            select: {
                id: true,
                tokenEncrypted: true,
                scopesGranted: true,
                revokedAt: true,
                disconnectRequestedAt: true,
                externalCalendarId: true,
                calendarRemovedAt: true,
                deadlinesEnabled: true,
                moduleFeeds: true,
                lastPushedAt: true,
            },
        });
        if (!row || row.revokedAt) return null;
        let entraTenantId: string | undefined;
        let consentWithdrawn = false;
        if (identity.provider === 'outlook-calendar') {
            const consent = await db.tenantCalendarConsent.findUnique({
                where: { tenantId_provider: { tenantId: identity.tenantId, provider: identity.provider } },
                select: { externalTenantId: true, revokedAt: true },
            });
            entraTenantId = consent?.externalTenantId ?? undefined;
            consentWithdrawn = !consent || consent.revokedAt !== null;
        }
        return {
            connectionId: row.id,
            token: parseStoredToken(row.tokenEncrypted),
            scopesGranted: row.scopesGranted,
            calendarId: row.externalCalendarId,
            calendarRemovedAt: row.calendarRemovedAt,
            deadlinesEnabled: row.deadlinesEnabled,
            moduleFeeds: row.moduleFeeds,
            disconnectRequestedAt: row.disconnectRequestedAt,
            lastPushedAt: row.lastPushedAt,
            entraTenantId,
            consentWithdrawn,
        };
    });
}

/**
 * The token as it is stored now, or null for a connection revoked meanwhile. A
 * run that holds an older one asks before it refreshes, and after a refresh was
 * refused: two jobs share one connection (the nightly push and a module's
 * feed), and the other may have rotated the pair since this one read it.
 */
export async function readStoredCalendarToken(
    run: CalendarTenantRun,
    identity: CalendarConnectionIdentity,
): Promise<CalendarTokenPayload | null> {
    return run(async (db) => {
        const row = await db.userCalendarConnection.findUnique({
            where: { tenantId_userId_provider: identityOf(identity) },
            select: { tokenEncrypted: true, revokedAt: true },
        });
        return !row || row.revokedAt ? null : parseStoredToken(row.tokenEncrypted);
    });
}

/**
 * Persist a rotated token. Called by `resolveCalendarAccessToken` BEFORE the
 * new token is used, because Microsoft invalidates the refresh token it
 * replaced. A connection revoked in the meantime matches nothing.
 */
export async function persistCalendarTokenForPush(
    run: CalendarTenantRun,
    identity: CalendarConnectionIdentity,
    token: CalendarTokenPayload,
): Promise<void> {
    await run(async (db) => {
        await db.userCalendarConnection.updateMany({
            where: { tenantId: identity.tenantId, userId: identity.userId, provider: identity.provider, revokedAt: null },
            data: { tokenEncrypted: JSON.stringify(token) },
        });
    });
}

/**
 * Revoke from the push path. Silent when the connection is already gone; says
 * whether this call is the one that ended it, for the caller that records it.
 * `letGo` forgets its calendar too: nothing of Inflect's is recorded in it any
 * more, so it was deleted, or what is left in it is the person's. `asked` ends
 * it only while its disconnect stands: one who connected again took it back.
 */
export async function revokeCalendarConnectionForPush(
    run: CalendarTenantRun,
    identity: CalendarConnectionIdentity,
    reason: string,
    opts: { letGo?: boolean; asked?: boolean } = {},
): Promise<boolean> {
    return run(async (db) => (await revokeIn(db, identity, reason, { ...opts, liveOnly: true })) > 0);
}

/** Stamp a completed push. */
export async function stampCalendarPushed(
    run: CalendarTenantRun,
    identity: CalendarConnectionIdentity,
    at: Date,
): Promise<void> {
    await run(async (db) => {
        await db.userCalendarConnection.updateMany({
            where: { tenantId: identity.tenantId, userId: identity.userId, provider: identity.provider, revokedAt: null },
            data: { lastPushedAt: at },
        });
    });
}

/**
 * Mark a connection as disconnecting: the person asked to disconnect and some
 * pushed events are still in their calendar. The token is KEPT so the nightly
 * run can finish the removals. An earlier stamp is kept, so the retry window
 * is measured from the first request, not the last.
 */
export async function markCalendarDisconnecting(
    run: CalendarTenantRun,
    identity: CalendarConnectionIdentity,
    at: Date,
): Promise<void> {
    await run(async (db) => {
        await db.userCalendarConnection.updateMany({
            where: {
                tenantId: identity.tenantId,
                userId: identity.userId,
                provider: identity.provider,
                revokedAt: null,
                disconnectRequestedAt: null,
            },
            data: { disconnectRequestedAt: at },
        });
    });
}

/** Deadlines still recorded as in the person's calendar. */
export async function countRecordedDeadlines(run: CalendarTenantRun, identity: CalendarConnectionIdentity): Promise<number> {
    return run((db) => db.userCalendarEventMapping.count({ where: { ...identityOf(identity), NOT: { remoteEventId: '' } } }));
}

/** The calendar recorded for the person, whether or not their connection is live. */
export async function readOwnCalendarId(run: CalendarTenantRun, identity: CalendarConnectionIdentity): Promise<string | null> {
    return run(async (db) => {
        const row = await db.userCalendarConnection.findUnique({
            where: { tenantId_userId_provider: identityOf(identity) },
            select: { externalCalendarId: true },
        });
        return row?.externalCalendarId ?? null;
    });
}

/** Record the calendar that was made. False when another run recorded one first, or the connection has ended. */
export async function recordOwnCalendar(
    run: CalendarTenantRun,
    identity: CalendarConnectionIdentity,
    calendarId: string,
): Promise<boolean> {
    return run(async (db) => {
        const r = await db.userCalendarConnection.updateMany({
            where: { ...identityOf(identity), revokedAt: null, externalCalendarId: null, calendarRemovedAt: null },
            data: { externalCalendarId: calendarId },
        });
        return r.count > 0;
    });
}

/**
 * The person deleted the calendar at the provider: nothing is pushed until they
 * ask for it again, and the records of the deadlines that were in it go, since
 * the events went with it. A module drops its own when it next runs. False when
 * it was recorded before, or the connection has another calendar by now.
 */
export async function recordOwnCalendarRemoved(
    run: CalendarTenantRun,
    identity: CalendarConnectionIdentity,
    calendarId: string,
    at: Date,
): Promise<boolean> {
    return run(async (db) => {
        const r = await db.userCalendarConnection.updateMany({
            where: { ...identityOf(identity), revokedAt: null, externalCalendarId: calendarId },
            data: { externalCalendarId: null, calendarRemovedAt: at },
        });
        if (r.count === 0) return false;
        await db.userCalendarEventMapping.deleteMany({ where: { ...identityOf(identity), externalCalendarId: calendarId } });
        return true;
    });
}

/**
 * A module's events stay in the calendar of an ENDED connection and their
 * records go: no token reaches them, so nothing will ever take them out. The
 * connection lets go of that calendar, or a person who connects again would
 * find everything in it twice. They delete the old one themselves.
 */
export async function letGoOfCalendarInTx(db: PrismaTx, at: { tenantId: string; connectionId: string; calendarId: string }): Promise<void> {
    await db.userCalendarConnection.updateMany({
        where: { id: at.connectionId, tenantId: at.tenantId, externalCalendarId: at.calendarId, revokedAt: { not: null } },
        data: { externalCalendarId: null },
    });
}

/** The person asks for the deleted calendar again: the next run that has something for it makes it. */
export async function clearOwnCalendarRemoved(run: CalendarTenantRun, identity: CalendarConnectionIdentity): Promise<boolean> {
    return run(async (db) => {
        const r = await db.userCalendarConnection.updateMany({
            where: { ...identityOf(identity), revokedAt: null, disconnectRequestedAt: null, calendarRemovedAt: { not: null } },
            data: { calendarRemovedAt: null },
        });
        return r.count > 0;
    });
}

/** Turn the deadlines on or off, on a live connection that is not being ended. */
export async function setDeadlinesWanted(run: CalendarTenantRun, identity: CalendarConnectionIdentity, wanted: boolean): Promise<boolean> {
    return run(async (db) => {
        const r = await db.userCalendarConnection.updateMany({
            where: { ...identityOf(identity), revokedAt: null, disconnectRequestedAt: null },
            data: { deadlinesEnabled: wanted },
        });
        return r.count > 0;
    });
}

/**
 * Claim the end of a connection nothing uses any more: its disconnect was asked
 * for, or no feed is wanted on it. Marked as disconnecting, so a feed turned on
 * at the same moment is refused instead of losing its calendar under it. False
 * when a feed still uses it.
 */
export async function claimUnusedConnection(run: CalendarTenantRun, identity: CalendarConnectionIdentity, at: Date): Promise<boolean> {
    return run(async (db) => {
        const unused = { ...identityOf(identity), revokedAt: null, moduleFeeds: { isEmpty: true } };
        const asked = await db.userCalendarConnection.count({ where: { ...unused, disconnectRequestedAt: { not: null } } });
        if (asked > 0) return true;
        const r = await db.userCalendarConnection.updateMany({
            where: { ...unused, disconnectRequestedAt: null, deadlinesEnabled: false },
            data: { disconnectRequestedAt: at },
        });
        return r.count > 0;
    });
}

// ─── A module's feed on the connection ────────────────────────────────

/**
 * Whether what the provider granted reaches a calendar of Inflect's own.
 * Microsoft's permission always does; Google's does since owner decision 856,
 * and a connection from before it has to be made again. One that has or had such
 * a calendar has shown that it can, whatever its redirect named.
 */
export function mayHaveOwnCalendar(
    provider: CalendarProviderId,
    connection: { scopesGranted: readonly string[]; calendarId: string | null; calendarRemovedAt: Date | null },
): boolean {
    return (
        provider !== 'google-calendar' ||
        connection.calendarId !== null ||
        connection.calendarRemovedAt !== null ||
        GOOGLE_CALENDAR_SCOPES.every((s) => connection.scopesGranted.includes(s))
    );
}

/**
 * A person's connection as a module's feed, or a page, sees it: never the token.
 *
 *   LIVE              in use; a feed can be turned on without signing in again
 *   CALENDAR_REMOVED  in use, but the person deleted the calendar
 *   DISCONNECTING     being ended
 *   MOVING            from before Inflect had a calendar of its own: the next
 *                     nightly run empties the person's first calendar and ends it
 *   ENDED             its token is destroyed; the person signs in again
 */
export type ConnectionStanding = 'LIVE' | 'CALENDAR_REMOVED' | 'DISCONNECTING' | 'MOVING' | 'ENDED';
export interface CalendarConnectionForFeed {
    id: string;
    calendarId: string | null;
    standing: ConnectionStanding;
}

function standingOf(row: {
    provider: CalendarProviderId;
    scopesGranted: string[];
    externalCalendarId: string | null;
    revokedAt: Date | null;
    disconnectRequestedAt: Date | null;
    calendarRemovedAt: Date | null;
}): ConnectionStanding {
    if (row.revokedAt) return 'ENDED';
    if (row.disconnectRequestedAt) return 'DISCONNECTING';
    if (!mayHaveOwnCalendar(row.provider, { ...row, calendarId: row.externalCalendarId })) return 'MOVING';
    return row.calendarRemovedAt ? 'CALENDAR_REMOVED' : 'LIVE';
}

/** The person's connections as a feed sees them, by provider. For a page: the token is not read. */
export async function readConnectionsForFeed(
    db: PrismaTx,
    who: { tenantId: string; userId: string },
): Promise<Map<CalendarProviderId, CalendarConnectionForFeed>> {
    const rows = await db.userCalendarConnection.findMany({
        where: { tenantId: who.tenantId, userId: who.userId },
        select: { id: true, provider: true, scopesGranted: true, externalCalendarId: true, calendarRemovedAt: true, revokedAt: true, disconnectRequestedAt: true },
        orderBy: { provider: 'asc' },
        take: CALENDAR_PROVIDERS.length,
    });
    const out = new Map<CalendarProviderId, CalendarConnectionForFeed>();
    for (const { provider, ...row } of rows) {
        if (isCalendarProviderId(provider)) out.set(provider, { id: row.id, calendarId: row.externalCalendarId, standing: standingOf({ provider, ...row }) });
    }
    return out;
}

/**
 * A module's feed is turned on, in the transaction that writes the module's own
 * row. False when the connection has ended or is being ended: the module's
 * write has to be rolled back then, since nothing would keep the token for it.
 */
export async function addModuleFeedInTx(db: PrismaTx, at: { tenantId: string; connectionId: string; feed: string }): Promise<boolean> {
    const live = { id: at.connectionId, tenantId: at.tenantId, revokedAt: null, disconnectRequestedAt: null };
    const r = await db.userCalendarConnection.updateMany({
        where: { ...live, NOT: { moduleFeeds: { has: at.feed } } },
        data: { moduleFeeds: { push: at.feed } },
    });
    if (r.count > 0) return true;
    return (await db.userCalendarConnection.count({ where: { ...live, moduleFeeds: { has: at.feed } } })) > 0;
}

/** A module's feed is gone, its last event with it, in the transaction that deletes the module's row. */
export async function dropModuleFeedInTx(db: PrismaTx, at: { tenantId: string; connectionId: string; feed: string }): Promise<void> {
    await db.$executeRaw`
        UPDATE "public"."UserCalendarConnection"
           SET "moduleFeeds" = array_remove("moduleFeeds", ${at.feed}), "updatedAt" = CURRENT_TIMESTAMP
         WHERE "id" = ${at.connectionId} AND "tenantId" = ${at.tenantId} AND ${at.feed} = ANY("moduleFeeds")`;
}

/**
 * A module takes its feed out, and nothing else is wanted on the connection:
 * that is a disconnect, and it is marked as one, so that it ends within
 * `DISCONNECT_RETRY_DAYS` however long the provider refuses the removals. With
 * the deadlines on, or another feed, the connection stays as it is.
 */
export async function markEndingWithLastFeedInTx(db: PrismaTx, at: { tenantId: string; connectionId: string; feed: string; now: Date }): Promise<boolean> {
    const r = await db.userCalendarConnection.updateMany({
        where: { id: at.connectionId, tenantId: at.tenantId, revokedAt: null, disconnectRequestedAt: null, deadlinesEnabled: false, moduleFeeds: { equals: [at.feed] } },
        data: { disconnectRequestedAt: at.now },
    });
    return r.count > 0;
}

/**
 * Whether the person is in the workspace at all, whatever their membership's
 * state. Not every way out of a workspace runs the member-removal hooks (a
 * firm's people leave a client's workspace with their assignment), and a token
 * of somebody who left is not kept: the nightly run disconnects for them.
 */
export async function hasLeftWorkspace(run: CalendarTenantRun, identity: CalendarConnectionIdentity): Promise<boolean> {
    return run(async (db) => (await db.tenantMembership.count({ where: { tenantId: identity.tenantId, userId: identity.userId } })) === 0);
}

/**
 * A removed member's connections, inside the removal: each is marked as
 * disconnecting, so the nightly run takes the pushed events out of their
 * calendar and then destroys the token. Without it the token of somebody who
 * left would be kept for as long as the provider honours it.
 */
export async function endConnectionsOfRemovedMemberInTx(db: PrismaTx, member: { tenantId: string; userId: string }, at: Date): Promise<number> {
    const r = await db.userCalendarConnection.updateMany({
        where: { tenantId: member.tenantId, userId: member.userId, revokedAt: null, disconnectRequestedAt: null },
        data: { disconnectRequestedAt: at },
    });
    return r.count;
}

/**
 * The outcomes the callback sends the person back with, as `?calendar=<outcome>`
 * on `/t/<slug>/calendar`, or on the page of the module whose feed they
 * connected for. A closed set, so the Connect control (step 4) can
 * word each one and nothing else reaches the URL — a provider's own error code
 * or description is never reflected.
 */
export const CALENDAR_CONNECT_OUTCOMES = [
    'connected',
    /** The person declined at the provider (`error=access_denied`). */
    'connect_declined',
    /** The provider answered with any other error. */
    'provider_error',
    /** Microsoft: the tenant-wide admin consent was withdrawn mid-flow. */
    'consent_withdrawn',
    /**
     * Microsoft: Entra answered that the organisation has not consented (the
     * admin consent Inflect recorded was removed in the Entra portal, or never
     * reached this directory). The remedy is the administrator's.
     */
    'consent_required',
    /** The exchange succeeded but issued no refresh token. */
    'no_refresh_token',
    /** The flow cookie was absent, forged, expired, or for another state/person. */
    'flow_invalid',
    /** The code exchange, the calendar's creation or the save failed. */
    'connect_failed',
    /** Connected for a module's feed that this workspace does not allow (any more). Nothing was stored. */
    'feed_refused',
] as const;
export type CalendarConnectOutcome = (typeof CALENDAR_CONNECT_OUTCOMES)[number];

/**
 * Record a connect that did not complete, for a callback that resolved a
 * tenant context. Audited and logged with the OUTCOME and the provider's error
 * CODE only: never the authorization code, a token, the verifier, or the
 * provider's `error_description`, which is prose that can carry an email
 * address or a directory name.
 */
export async function recordCalendarConnectFailure(
    ctx: RequestContext,
    input: { provider: CalendarProviderId; outcome: Exclude<CalendarConnectOutcome, 'connected'>; providerErrorCode?: string | null },
): Promise<void> {
    // The provider's code is OAuth's own vocabulary (`access_denied`,
    // `invalid_scope`, …); anything outside its shape is dropped, not stored.
    const providerErrorCode =
        input.providerErrorCode && /^[a-z_]{1,64}$/.test(input.providerErrorCode) ? input.providerErrorCode : undefined;
    logger.warn('calendar connect did not complete', {
        component: 'user-calendar-connection',
        tenantId: ctx.tenantId,
        provider: input.provider,
        outcome: input.outcome,
        providerErrorCode,
    });
    await runInTenantContext(ctx, async (db) => {
        await logEvent(db, ctx, {
            action: 'CALENDAR_CONNECT_FAILED',
            // No connection row exists for a connect that never completed, so
            // the subject is the person who tried.
            entityType: 'User',
            entityId: ctx.userId,
            details: `Personal calendar connect did not complete (${input.provider}: ${input.outcome})`,
            detailsJson: {
                category: 'access',
                operation: 'grant_failed',
                summary: `Personal calendar connect did not complete (${input.provider}: ${input.outcome})`,
                reason: input.outcome,
            },
            metadata: { provider: input.provider, outcome: input.outcome, providerErrorCode },
        });
    });
}

/**
 * The stored payload, or a refusal. A value still carrying an envelope prefix
 * is a ciphertext the extension could not decrypt (no DEK in this context) —
 * parsing it would throw an error quoting it, and using it would be worse.
 */
function parseStoredToken(stored: string): CalendarTokenPayload {
    if (!stored || isEncryptedValue(stored)) {
        throw new InternalError('calendar token could not be decrypted in this context');
    }
    return JSON.parse(stored) as CalendarTokenPayload;
}

/** What the settings surface shows. Never includes the token. */
export async function listCalendarConnections(
    ctx: RequestContext,
): Promise<CalendarConnectionSummary[]> {
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.userCalendarConnection.findMany({
            where: { tenantId: ctx.tenantId, userId: ctx.userId },
            orderBy: { provider: 'asc' },
            take: CALENDAR_PROVIDERS.length,
        });
        const counts = await db.userCalendarEventMapping.groupBy({
            by: ['provider'],
            where: { tenantId: ctx.tenantId, userId: ctx.userId, NOT: { remoteEventId: '' } },
            _count: { _all: true },
        });
        const byProvider = new Map(counts.map((c) => [c.provider, c._count._all]));
        return rows.map((row) => ({ ...toSummary(row), undeletedEventCount: byProvider.get(row.provider) ?? 0 }));
    });
}

function toSummary(row: {
    id: string;
    provider: string;
    connectedAt: Date;
    revokedAt: Date | null;
    revokedReason: string | null;
    lastPushedAt: Date | null;
    scopesGranted: string[];
    disconnectRequestedAt: Date | null;
    calendarRemovedAt: Date | null;
    deadlinesEnabled: boolean;
    moduleFeeds: string[];
}): Omit<CalendarConnectionSummary, 'undeletedEventCount'> {
    return {
        id: row.id,
        provider: row.provider as CalendarProviderId,
        connectedAt: row.connectedAt,
        revokedAt: row.revokedAt,
        revokedReason: row.revokedReason,
        lastPushedAt: row.lastPushedAt,
        scopesGranted: row.scopesGranted,
        disconnectRequestedAt: row.disconnectRequestedAt,
        calendarRemovedAt: row.calendarRemovedAt,
        deadlinesEnabled: row.deadlinesEnabled,
        moduleFeeds: row.moduleFeeds,
    };
}
