/**
 * Reading a team calendar's busy times into CRM (Inflect Business P08.3a).
 *
 * A calendar connection is read with free and busy access only: each event
 * comes with its times, whether it takes them and how it repeats, never a
 * title, a description or the people, and CRM keeps nothing more. Bookings
 * (P08.3b) offer only times these events leave free.
 *
 * A synchronisation is asked for like a mailbox's (`requestCrmChannelSync`
 * in channel-sync.ts, one `crm-channel-sync` outbox event per connection at
 * a time) and the job runs `syncCrmCalendar` as the workspace's system
 * principal. It reads the provider's changes page by page from the
 * connection's cursor, OUTSIDE any transaction, and writes each page in a
 * transaction of its own that locks the connection and asks again (live, not
 * paused, the grant it read with, the cursor it read from), so a revocation
 * or a pause stops a synchronisation already under way.
 *
 * An event is kept once per connection and provider id, with the provider's
 * revision of it (`providerVersion`): a change is applied only when its
 * revision is HIGHER than the one kept, so three copies of one change are one
 * row, and a delayed copy of an older revision (a cancelled event's earlier
 * booking, say) never puts back what a later one took away. A cancelled event
 * is kept, cancelled, for that reason.
 *
 * A read from no cursor (the first, or a restart after the provider could no
 * longer resume from the one CRM held) is a FULL read: when it has read every
 * page, an event it did not see has gone at the provider, and is marked
 * removed. Until then the calendar is not fresh.
 *
 * A calendar's busy times are FRESH only while its last synchronisation
 * succeeded, read everything, finished any full read and is younger than
 * `CRM_CALENDAR_FRESH_MS`. A stale calendar offers no time; reading it asks
 * for a synchronisation, unless it failed `CRM_CHANNEL_SYNC_RETRY_LIMIT`
 * times in a row, after which only a manager's synchronisation asks again.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest } from '@/lib/errors/types';
import { canonicalTimeZone } from '@/lib/tasks/deadline';
import type { ChannelCalendarEvent, ChannelFailure } from '@/lib/crm/channels/contract';
import { channelAdapterFor } from '@/lib/crm/channels/resolve';
import type { SyntheticCalendar, SyntheticCalendarEvent } from '@/lib/crm/channels/synthetic';
import {
    CRM_CALENDAR_EVENT_MAX_MS,
    CRM_CALENDAR_RECURRENCE_COUNT_MAX,
    CRM_CALENDAR_RECURRENCE_FREQUENCIES,
    CRM_CALENDAR_RECURRENCE_INTERVAL_MAX,
    CRM_CALENDAR_EVENT_STATUSES,
    busyIntervals,
    type BusyInterval,
    type CrmCalendarEventTimes,
} from '@/lib/crm/calendar-busy';
import { CRM_CHANNEL_SYNC_RETRY_LIMIT, appendChannelSyncRequestInTx } from './channel-sync';

/** Changes asked of the provider per page, and pages per synchronisation. */
export const CRM_CALENDAR_SYNC_PAGE_SIZE = 100;
export const CRM_CALENDAR_SYNC_MAX_PAGES = 10;
/** How long a successful synchronisation keeps a calendar's busy times fresh. */
export const CRM_CALENDAR_FRESH_MS = 15 * 60_000;
/** The most events one busy-time read takes; more and the calendar offers no time. */
export const CRM_CALENDAR_BUSY_READ_MAX = 5000;
/**
 * The longest range one busy-time read covers. Within it no series expands
 * past `CRM_CALENDAR_EXPANSION_MAX` occurrences, so nothing busy is cut off.
 */
export const CRM_CALENDAR_BUSY_RANGE_MAX_MS = 92 * 86_400_000;

const PROVIDER_ID = /^[^\u0000-\u001f\u007f]{1,200}$/;
const VERSION_MAX = 2_147_483_647;

export type CrmCalendarSyncOutcome =
    | 'SYNCED'
    | 'MORE_TO_READ'
    | 'NOT_FOUND'
    | 'NOT_A_CALENDAR'
    | 'REVOKED'
    | 'PAUSED'
    | 'OVERTAKEN'
    | 'GRANT_REVOKED'
    | 'PROVIDER_FAILED';

export interface CrmCalendarSyncResult {
    outcome: CrmCalendarSyncOutcome;
    failure: ChannelFailure | null;
    pages: number;
    eventsRead: number;
    eventsAdded: number;
    eventsUpdated: number;
    /** Copies at a revision CRM already had, or an older one. */
    eventsIgnored: number;
    /** Events a finished full read did not see, marked removed. */
    eventsRemoved: number;
    restarted: boolean;
}

/** The synthetic provider's calendar for a connection, kept by CRM in `CrmChannelFixtureEvent`. */
export function syntheticCalendarFor(ctx: RequestContext, connectionId: string): SyntheticCalendar {
    return {
        read: (afterSeq, take) =>
            runInTenantContext(ctx, async (db) => {
                const [rows, first] = await Promise.all([
                    db.crmChannelFixtureEvent.findMany({
                        where: { tenantId: ctx.tenantId, connectionId, seq: { gt: afterSeq } },
                        orderBy: { seq: 'asc' },
                        take,
                    }),
                    db.crmChannelFixtureEvent.aggregate({ where: { tenantId: ctx.tenantId, connectionId }, _min: { seq: true } }),
                ]);
                const events: SyntheticCalendarEvent[] = rows.map((r) => ({
                    seq: r.seq,
                    providerEventId: r.providerEventId,
                    providerVersion: r.providerVersion,
                    status: r.status,
                    startsAt: r.startsAt,
                    endsAt: r.endsAt,
                    timeZone: r.timeZone,
                    recurrence: r.recurrenceFrequency
                        ? {
                              frequency: r.recurrenceFrequency,
                              interval: r.recurrenceInterval ?? 1,
                              count: r.recurrenceCount,
                              until: r.recurrenceUntil,
                          }
                        : null,
                    seriesEventId: r.seriesEventId,
                    originalStartsAt: r.originalStartsAt,
                }));
                return { events, firstSeq: first._min.seq ?? null };
            }),
    };
}

function validDate(d: unknown): d is Date {
    return d instanceof Date && !Number.isNaN(d.getTime());
}

/** Whether an event is in the documented shape; a page holding one that is not is refused whole. */
export function readableCalendarEvent(e: ChannelCalendarEvent): boolean {
    if (typeof e !== 'object' || e === null) return false;
    if (typeof e.providerEventId !== 'string' || !PROVIDER_ID.test(e.providerEventId)) return false;
    if (!Number.isInteger(e.providerVersion) || e.providerVersion < 1 || e.providerVersion > VERSION_MAX) return false;
    if (!(CRM_CALENDAR_EVENT_STATUSES as readonly string[]).includes(e.status)) return false;
    if (!validDate(e.startsAt) || !validDate(e.endsAt)) return false;
    const length = e.endsAt.getTime() - e.startsAt.getTime();
    if (length <= 0 || length > CRM_CALENDAR_EVENT_MAX_MS) return false;
    const isException = e.seriesEventId !== null || e.originalStartsAt !== null;
    if (isException) {
        if (typeof e.seriesEventId !== 'string' || !PROVIDER_ID.test(e.seriesEventId) || !validDate(e.originalStartsAt)) return false;
        if (e.seriesEventId === e.providerEventId || e.recurrence !== null) return false;
    }
    if (e.recurrence !== null) {
        const r = e.recurrence;
        if (typeof r !== 'object' || !(CRM_CALENDAR_RECURRENCE_FREQUENCIES as readonly string[]).includes(r.frequency)) return false;
        if (!Number.isInteger(r.interval) || r.interval < 1 || r.interval > CRM_CALENDAR_RECURRENCE_INTERVAL_MAX) return false;
        if (r.count !== null && (!Number.isInteger(r.count) || r.count < 1 || r.count > CRM_CALENDAR_RECURRENCE_COUNT_MAX)) return false;
        if (r.until !== null && (!validDate(r.until) || r.until < e.startsAt)) return false;
        if (canonicalTimeZone(e.timeZone) === null) return false;
    } else if (e.timeZone !== null) {
        return false;
    }
    return true;
}

function columnsOf(e: ChannelCalendarEvent) {
    return {
        providerVersion: e.providerVersion,
        status: e.status,
        startsAt: e.startsAt,
        endsAt: e.endsAt,
        timeZone: e.recurrence ? canonicalTimeZone(e.timeZone) : null,
        recurrenceFrequency: e.recurrence?.frequency ?? null,
        recurrenceInterval: e.recurrence?.interval ?? null,
        recurrenceCount: e.recurrence?.count ?? null,
        recurrenceUntil: e.recurrence?.until ?? null,
        seriesEventId: e.seriesEventId,
        originalStartsAt: e.originalStartsAt,
    };
}

type PageWrite =
    | { outcome: 'WRITTEN'; added: number; updated: number; ignored: number }
    | { outcome: 'REVOKED' | 'PAUSED' | 'OVERTAKEN' };

async function lockConnection(db: PrismaTx, ctx: RequestContext, connectionId: string) {
    await db.$queryRawUnsafe(
        'SELECT "id" FROM "CrmChannelConnection" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE',
        ctx.tenantId,
        connectionId,
    );
    return db.crmChannelConnection.findFirst({
        where: { id: connectionId, tenantId: ctx.tenantId },
        select: { revokedAt: true, syncPausedAt: true, grantedAt: true, syncCursor: true, syncFullReadSince: true },
    });
}

async function writeCalendarPage(
    ctx: RequestContext,
    connectionId: string,
    read: { grantedAt: Date; storedCursor: string | null; readFrom: string | null; nextCursor: string },
    events: ChannelCalendarEvent[],
): Promise<PageWrite> {
    return runInTenantContext(ctx, async (db) => {
        const now = await lockConnection(db, ctx, connectionId);
        if (!now || now.revokedAt) return { outcome: 'REVOKED' };
        if (now.syncPausedAt) return { outcome: 'PAUSED' };
        if (now.grantedAt.getTime() !== read.grantedAt.getTime() || now.syncCursor !== read.storedCursor) return { outcome: 'OVERTAKEN' };
        const seenAt = new Date();

        // The highest revision of each event in the page, then against what is kept.
        const latest = new Map<string, ChannelCalendarEvent>();
        for (const e of events) {
            const held = latest.get(e.providerEventId);
            if (!held || held.providerVersion < e.providerVersion) latest.set(e.providerEventId, e);
        }
        const ids = [...latest.keys()];
        const kept = ids.length === 0
            ? []
            : await db.crmCalendarEvent.findMany({
                  where: { tenantId: ctx.tenantId, connectionId, providerEventId: { in: ids } },
                  select: { id: true, providerEventId: true, providerVersion: true },
                  take: ids.length,
              });
        const keptById = new Map(kept.map((k) => [k.providerEventId, k] as const));
        const fresh: Prisma.CrmCalendarEventCreateManyInput[] = [];
        const newer: Array<{ id: string; event: ChannelCalendarEvent }> = [];
        const seenOnly: string[] = [];
        for (const e of latest.values()) {
            const k = keptById.get(e.providerEventId);
            if (!k) fresh.push({ tenantId: ctx.tenantId, connectionId, providerEventId: e.providerEventId, lastSeenAt: seenAt, ...columnsOf(e) });
            else if (k.providerVersion < e.providerVersion) newer.push({ id: k.id, event: e });
            else seenOnly.push(k.id);
        }
        if (fresh.length > 0) await db.crmCalendarEvent.createMany({ data: fresh });
        for (const n of newer) {
            await db.crmCalendarEvent.updateMany({
                where: { tenantId: ctx.tenantId, id: n.id },
                data: { ...columnsOf(n.event), lastSeenAt: seenAt, removedAt: null },
            });
        }
        if (seenOnly.length > 0) {
            await db.crmCalendarEvent.updateMany({ where: { tenantId: ctx.tenantId, id: { in: seenOnly } }, data: { lastSeenAt: seenAt } });
        }
        await db.crmChannelConnection.updateMany({
            where: { tenantId: ctx.tenantId, id: connectionId },
            data: {
                syncCursor: read.nextCursor,
                // A read from no cursor starts a full read from this page.
                ...(read.readFrom === null ? { syncFullReadSince: seenAt } : {}),
            },
        });
        return { outcome: 'WRITTEN', added: fresh.length, updated: newer.length, ignored: events.length - fresh.length - newer.length };
    });
}

async function recordFailure(ctx: RequestContext, connectionId: string, failure: ChannelFailure): Promise<void> {
    await runInTenantContext(ctx, (db) =>
        db.crmChannelConnection.updateMany({
            where: { id: connectionId, tenantId: ctx.tenantId, revokedAt: null },
            data: {
                lastSyncAt: new Date(),
                lastSyncOutcome: failure === 'GRANT_REVOKED' ? 'REVOKED' : 'FAILED',
                lastSyncCode: failure,
                syncFailureCount: { increment: 1 },
            },
        }),
    );
}

/**
 * Read a calendar's busy times into CRM, as described above. Run by the
 * `crm-channel-sync` job as the workspace's system principal.
 */
export async function syncCrmCalendar(ctx: RequestContext, connectionId: string): Promise<CrmCalendarSyncResult> {
    const result: CrmCalendarSyncResult = {
        outcome: 'SYNCED',
        failure: null,
        pages: 0,
        eventsRead: 0,
        eventsAdded: 0,
        eventsUpdated: 0,
        eventsIgnored: 0,
        eventsRemoved: 0,
        restarted: false,
    };
    const done = (outcome: CrmCalendarSyncOutcome): CrmCalendarSyncResult => ({ ...result, outcome });

    const start = await runInTenantContext(ctx, (db) =>
        db.crmChannelConnection.findFirst({
            where: { id: connectionId, tenantId: ctx.tenantId },
            select: { kind: true, provider: true, grantToken: true, grantedAt: true, revokedAt: true, syncPausedAt: true, syncCursor: true },
        }),
    );
    if (!start) return done('NOT_FOUND');
    if (start.kind !== 'CALENDAR') return done('NOT_A_CALENDAR');
    if (start.revokedAt || !start.grantToken) return done('REVOKED');
    if (start.syncPausedAt) return done('PAUSED');

    const adapter = channelAdapterFor({ provider: start.provider }, { calendar: syntheticCalendarFor(ctx, connectionId) });
    let storedCursor = start.syncCursor;
    let readFrom = start.syncCursor;
    let more = true;

    while (more && result.pages < CRM_CALENDAR_SYNC_MAX_PAGES) {
        let page;
        try {
            page = await adapter.listEvents(start.grantToken, { cursor: readFrom, limit: CRM_CALENDAR_SYNC_PAGE_SIZE });
        } catch {
            page = { ok: false as const, failure: 'UNEXPECTED_SHAPE' as const };
        }
        if (!page.ok && page.failure === 'CURSOR_EXPIRED' && readFrom !== null && !result.restarted) {
            result.restarted = true;
            readFrom = null;
            continue;
        }
        const failure: ChannelFailure | null = !page.ok
            ? page.failure
            : Array.isArray(page.value.events) && page.value.events.every(readableCalendarEvent) && typeof page.value.nextCursor === 'string'
                ? null
                : 'UNEXPECTED_SHAPE';
        if (failure !== null || !page.ok) {
            const code = failure ?? 'UNEXPECTED_SHAPE';
            const outcome = code === 'GRANT_REVOKED' ? 'GRANT_REVOKED' : 'PROVIDER_FAILED';
            await recordFailure(ctx, connectionId, code);
            await logSync(ctx, connectionId, { ...result, outcome, failure: code });
            return { ...result, outcome, failure: code };
        }
        result.pages += 1;
        result.eventsRead += page.value.events.length;
        const written = await writeCalendarPage(
            ctx,
            connectionId,
            { grantedAt: start.grantedAt, storedCursor, readFrom, nextCursor: page.value.nextCursor },
            page.value.events,
        );
        if (written.outcome !== 'WRITTEN') return done(written.outcome);
        result.eventsAdded += written.added;
        result.eventsUpdated += written.updated;
        result.eventsIgnored += written.ignored;
        storedCursor = page.value.nextCursor;
        readFrom = page.value.nextCursor;
        more = page.value.more;
    }

    const outcome: CrmCalendarSyncOutcome = more ? 'MORE_TO_READ' : 'SYNCED';
    const finished = await runInTenantContext(ctx, async (db) => {
        const now = await lockConnection(db, ctx, connectionId);
        if (!now || now.revokedAt || now.syncCursor !== storedCursor) return null;
        let removed = 0;
        if (!more && now.syncFullReadSince) {
            // A full read is complete: what it did not see has gone at the provider.
            const swept = await db.crmCalendarEvent.updateMany({
                where: {
                    tenantId: ctx.tenantId,
                    connectionId,
                    removedAt: null,
                    lastSeenAt: { lt: now.syncFullReadSince },
                },
                data: { status: 'CANCELLED', removedAt: new Date() },
            });
            removed = swept.count;
        }
        await db.crmChannelConnection.updateMany({
            where: { tenantId: ctx.tenantId, id: connectionId },
            data: {
                lastSyncAt: new Date(),
                lastSyncOutcome: 'OK',
                lastSyncCode: more ? 'CRM_CALENDAR_SYNC_MORE_TO_READ' : null,
                syncFailureCount: 0,
                ...(!more ? { syncFullReadSince: null } : {}),
            },
        });
        return removed;
    });
    if (finished === null) return done('OVERTAKEN');
    result.eventsRemoved = finished;
    await logSync(ctx, connectionId, { ...result, outcome });
    return done(outcome);
}

async function logSync(ctx: RequestContext, connectionId: string, result: CrmCalendarSyncResult): Promise<void> {
    await runInTenantContext(ctx, (db) =>
        logEvent(db, ctx, {
            action: 'CRM_CALENDAR_SYNCED',
            entityType: 'CrmChannelConnection',
            entityId: connectionId,
            details: 'Calendar busy times read into CRM',
            detailsJson: {
                category: 'custom',
                event: 'crm_calendar_synced',
                outcome: result.outcome,
                failure: result.failure,
                pages: result.pages,
                eventsRead: result.eventsRead,
                eventsAdded: result.eventsAdded,
                eventsUpdated: result.eventsUpdated,
                eventsIgnored: result.eventsIgnored,
                eventsRemoved: result.eventsRemoved,
                restarted: result.restarted,
            },
        }),
    );
}

export type CrmCalendarFreshness =
    | { state: 'FRESH' }
    | { state: 'STALE'; reason: 'NEVER_SYNCED' | 'OUT_OF_DATE' | 'LAST_SYNC_FAILED' | 'READING' }
    | { state: 'UNAVAILABLE'; reason: 'REVOKED' | 'PAUSED' | 'RETRY_LIMIT' | 'TOO_MANY_EVENTS' };

interface FreshnessInput {
    revokedAt: Date | null;
    syncPausedAt: Date | null;
    syncFailureCount: number;
    lastSyncAt: Date | null;
    lastSyncOutcome: string | null;
    lastSyncCode: string | null;
    syncFullReadSince: Date | null;
}

/** Whether a calendar's busy times may be trusted at `now`, as described above. */
export function calendarFreshness(c: FreshnessInput, now: Date): CrmCalendarFreshness {
    if (c.revokedAt) return { state: 'UNAVAILABLE', reason: 'REVOKED' };
    if (c.syncPausedAt) return { state: 'UNAVAILABLE', reason: 'PAUSED' };
    if (c.syncFailureCount >= CRM_CHANNEL_SYNC_RETRY_LIMIT) return { state: 'UNAVAILABLE', reason: 'RETRY_LIMIT' };
    if (!c.lastSyncAt) return { state: 'STALE', reason: 'NEVER_SYNCED' };
    if (c.lastSyncOutcome !== 'OK') return { state: 'STALE', reason: 'LAST_SYNC_FAILED' };
    if (c.lastSyncCode !== null || c.syncFullReadSince !== null) return { state: 'STALE', reason: 'READING' };
    if (now.getTime() - c.lastSyncAt.getTime() > CRM_CALENDAR_FRESH_MS) return { state: 'STALE', reason: 'OUT_OF_DATE' };
    return { state: 'FRESH' };
}

export interface CrmCalendarBusy {
    freshness: CrmCalendarFreshness;
    /** Empty unless FRESH: a calendar that cannot be trusted offers no time. */
    intervals: BusyInterval[];
    /** Whether a synchronisation was asked for because the calendar was stale. */
    refreshRequested: boolean;
}

/**
 * A calendar's busy times between `from` and `to` (P08.3a), for a booking
 * that has already decided the caller may use the calendar; null when the
 * connection is not a calendar of the workspace. Stale, or more events than
 * one read takes, offers no time. With `refreshIfStale`, a stale calendar is
 * asked for again in the caller's transaction.
 */
export async function readCalendarBusyInTx(
    db: PrismaTx,
    ctx: RequestContext,
    connectionId: string,
    range: { from: Date; to: Date },
    options: { refreshIfStale: boolean },
): Promise<CrmCalendarBusy | null> {
    if (!validDate(range.from) || !validDate(range.to) || range.to <= range.from
        || range.to.getTime() - range.from.getTime() > CRM_CALENDAR_BUSY_RANGE_MAX_MS) {
        throw badRequest('Ask for busy times over at most 92 days.', { reason: 'CRM_CALENDAR_RANGE_INVALID' });
    }
    // An occurrence starting this long before the range may still reach into it.
    const earliest = new Date(range.from.getTime() - CRM_CALENDAR_EVENT_MAX_MS);
    const c = await db.crmChannelConnection.findFirst({
        where: { id: connectionId, tenantId: ctx.tenantId, kind: 'CALENDAR' },
        select: {
            revokedAt: true,
            syncPausedAt: true,
            syncFailureCount: true,
            lastSyncAt: true,
            lastSyncOutcome: true,
            lastSyncCode: true,
            syncFullReadSince: true,
        },
    });
    if (!c) return null;
    const freshness = calendarFreshness(c, new Date());
    if (freshness.state !== 'FRESH') {
        // A stale calendar is asked for again, once per waiting request; one
        // that failed too often waits for a manager.
        const refreshRequested = freshness.state === 'STALE' && options.refreshIfStale
            ? (await appendChannelSyncRequestInTx(db, ctx, connectionId)).requested
            : false;
        return { freshness, intervals: [], refreshRequested };
    }
    const rows = await db.crmCalendarEvent.findMany({
        where: {
            tenantId: ctx.tenantId,
            connectionId,
            removedAt: null,
            OR: [
                // A single event or an exception whose own time overlaps.
                { startsAt: { lt: range.to }, endsAt: { gt: range.from } },
                // A series that may still repeat into the range.
                {
                    recurrenceFrequency: { not: null },
                    startsAt: { lt: range.to },
                    OR: [{ recurrenceUntil: null }, { recurrenceUntil: { gte: earliest } }],
                },
                // An exception moving an occurrence the range may hold.
                { seriesEventId: { not: null }, originalStartsAt: { gte: earliest, lt: range.to } },
            ],
        },
        orderBy: { startsAt: 'asc' },
        take: CRM_CALENDAR_BUSY_READ_MAX + 1,
    });
    if (rows.length > CRM_CALENDAR_BUSY_READ_MAX) {
        return { freshness: { state: 'UNAVAILABLE', reason: 'TOO_MANY_EVENTS' }, intervals: [], refreshRequested: false };
    }
    const events: CrmCalendarEventTimes[] = rows.map((r) => ({
        providerEventId: r.providerEventId,
        status: r.status,
        startsAt: r.startsAt,
        endsAt: r.endsAt,
        timeZone: r.timeZone,
        recurrence: r.recurrenceFrequency
            ? { frequency: r.recurrenceFrequency, interval: r.recurrenceInterval ?? 1, count: r.recurrenceCount, until: r.recurrenceUntil }
            : null,
        seriesEventId: r.seriesEventId,
        originalStartsAt: r.originalStartsAt,
    }));
    return { freshness, intervals: busyIntervals(events, range), refreshRequested: false };
}
