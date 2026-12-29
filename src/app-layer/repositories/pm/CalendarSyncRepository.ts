/**
 * Calendar sync's three tables (Islestone module A18a; Islestone's
 * `CalendarSyncRepository.ts`, sub-phase 3.3b, same licensor; its ADR 0011):
 * the workspace's switch, each member's work items as a feed of their calendar
 * connection, and the record of each pushed event. Every query names the
 * workspace (`tenantId`) on top of row-level security, and every read a member
 * makes names the member. The connection itself, its token and its calendar are
 * Platform's (`usecases/user-calendar-connection.ts`, owner decisions 825 and
 * 856): a feed is on while its row says so, and runs while the connection it
 * names is live.
 */
import type { CalendarConnectionState, CalendarProvider, CalendarSyncedEventKind, CalendarSyncedEventState, Prisma } from '@prisma/client';

import { projectRowVisibilityWhere, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

type Ctx = Pick<RequestContext, 'tenantId'>;

/** The most rows one connection's run reads (1,000 items and 200 milestones, plus the ones on their way out). */
export const SYNCED_EVENTS_TAKE = 5_000;

export const connectionSelect = {
    id: true,
    tenantId: true,
    userId: true,
    provider: true,
    state: true,
    credentialId: true,
    externalCalendarId: true,
    syncCursor: true,
    lastSyncedAt: true,
    connectedAt: true,
} satisfies Prisma.CalendarConnectionSelect;
export type ConnectionRow = Prisma.CalendarConnectionGetPayload<{ select: typeof connectionSelect }>;

/** A feed whose events can be pushed now: it is on, and its connection is live and has, or may have, its calendar. */
const RUNNING = { state: 'CONNECTED', credential: { is: { revokedAt: null, disconnectRequestedAt: null, calendarRemovedAt: null } } } satisfies Prisma.CalendarConnectionWhereInput;

export const syncedEventSelect = {
    id: true,
    kind: true,
    workItemId: true,
    milestoneId: true,
    remoteEventId: true,
    clientEventId: true,
    pushedDueDate: true,
    contentHash: true,
    remoteVersion: true,
    state: true,
} satisfies Prisma.CalendarSyncedEventSelect;
export type SyncedEventRow = Prisma.CalendarSyncedEventGetPayload<{ select: typeof syncedEventSelect }>;

export class CalendarSyncRepository {
    // ─── Settings ────────────────────────────────────────────────────

    static async settings(db: PrismaTx, ctx: Ctx) {
        return db.tenantCalendarSettings.findUnique({ where: { tenantId: ctx.tenantId } });
    }

    /** Read the row FOR UPDATE (creating it, off), so concurrent changes to the switch serialise. */
    static async lockSettings(db: PrismaTx, ctx: Ctx) {
        await db.tenantCalendarSettings.upsert({ where: { tenantId: ctx.tenantId }, create: { tenantId: ctx.tenantId }, update: {} });
        await db.$queryRaw`SELECT 1 FROM "pm"."TenantCalendarSettings" WHERE "tenantId" = ${ctx.tenantId} FOR UPDATE`;
        return db.tenantCalendarSettings.findUniqueOrThrow({ where: { tenantId: ctx.tenantId } });
    }

    static async setSyncEnabled(db: PrismaTx, ctx: Ctx, syncEnabled: boolean) {
        return db.tenantCalendarSettings.update({ where: { tenantId: ctx.tenantId }, data: { syncEnabled, version: { increment: 1 } } });
    }

    // ─── Feeds ───────────────────────────────────────────────────────

    static async connectionsOfUser(db: PrismaTx, ctx: Ctx, userId: string): Promise<ConnectionRow[]> {
        return db.calendarConnection.findMany({ where: { tenantId: ctx.tenantId, userId }, orderBy: { provider: 'asc' }, take: 2, select: connectionSelect });
    }

    static async connectionOfUser(db: PrismaTx, ctx: Ctx, userId: string, provider: CalendarProvider): Promise<ConnectionRow | null> {
        return db.calendarConnection.findUnique({ where: { tenantId_userId_provider: { tenantId: ctx.tenantId, userId, provider } }, select: connectionSelect });
    }

    static async connection(db: PrismaTx, ctx: Ctx, id: string): Promise<ConnectionRow | null> {
        return db.calendarConnection.findFirst({ where: { id, tenantId: ctx.tenantId }, select: connectionSelect });
    }

    /** How many feeds the workspace has by provider, running or being taken out (Settings shows counts, never who). */
    static async countsByProvider(db: PrismaTx, ctx: Ctx) {
        return db.calendarConnection.groupBy({ by: ['provider', 'state'], where: { tenantId: ctx.tenantId, OR: [RUNNING, { state: 'DISCONNECTING' }] }, _count: { _all: true }, orderBy: [{ provider: 'asc' }, { state: 'asc' }] });
    }

    /** The running feeds of the named members (the push after a change, decision 233). */
    static async connectedOfUsers(db: PrismaTx, ctx: Ctx, userIds: readonly string[]) {
        if (userIds.length === 0) return [];
        return db.calendarConnection.findMany({
            where: { tenantId: ctx.tenantId, userId: { in: [...userIds] }, ...RUNNING },
            orderBy: { id: 'asc' },
            take: userIds.length * 2,
            select: { id: true },
        });
    }

    /**
     * The running feeds of the assignees of the named items, deleted items
     * included (a push after a change to those items, decision 233). One
     * statement: the items by primary key, joined to their assignee's feeds
     * and, by its key, the connection each runs on.
     */
    static async connectedOfAssignees(db: PrismaTx, ctx: Ctx, workItemIds: readonly string[]): Promise<Array<{ id: string }>> {
        if (workItemIds.length === 0) return [];
        return db.$queryRaw<Array<{ id: string }>>`
            SELECT DISTINCT c."id"
              FROM "pm"."WorkItem" w
              JOIN "pm"."CalendarConnection" c ON c."tenantId" = w."tenantId" AND c."userId" = w."assigneeId"
              JOIN "public"."UserCalendarConnection" u ON u."id" = c."credentialId" AND u."tenantId" = c."tenantId"
             WHERE w."tenantId" = ${ctx.tenantId}
               AND w."id" = ANY(${[...workItemIds]}::text[])
               AND c."state" = 'CONNECTED'
               AND u."revokedAt" IS NULL AND u."disconnectRequestedAt" IS NULL AND u."calendarRemovedAt" IS NULL
             LIMIT ${workItemIds.length * 2}`;
    }

    /** The workspace's running feeds, bounded (a quarter hour's runs, a change every member's calendar may show). */
    static async runningIds(db: PrismaTx, ctx: Ctx, take: number) {
        return db.calendarConnection.findMany({ where: { tenantId: ctx.tenantId, ...RUNNING }, orderBy: { id: 'asc' }, take, select: { id: true } });
    }

    /** The workspace's feeds in a state, whatever their connection is, bounded (the switch turned off, the teardowns still to do). */
    static async idsInState(db: PrismaTx, ctx: Ctx, state: 'CONNECTED' | 'DISCONNECTING', take: number) {
        return db.calendarConnection.findMany({ where: { tenantId: ctx.tenantId, state }, orderBy: { id: 'asc' }, take, select: { id: true } });
    }

    /**
     * Turn the member's feed on, on the connection named. One that is on
     * already (they signed in again after the provider refused the old token)
     * keeps its calendar, its cursor and its recorded events: the run finds out
     * whether the connection still has the same calendar (`adoptCalendar`).
     */
    static async turnOn(db: PrismaTx, ctx: Ctx, data: { userId: string; provider: CalendarProvider; credentialId: string }): Promise<ConnectionRow> {
        return db.calendarConnection.upsert({
            where: { tenantId_userId_provider: { tenantId: ctx.tenantId, userId: data.userId, provider: data.provider } },
            create: { tenantId: ctx.tenantId, ...data, state: 'CONNECTED' },
            update: { credentialId: data.credentialId, state: 'CONNECTED', connectedAt: new Date() },
            select: connectionSelect,
        });
    }

    static async markDisconnecting(db: PrismaTx, ctx: Ctx, ids: readonly string[]): Promise<number> {
        if (ids.length === 0) return 0;
        const r = await db.calendarConnection.updateMany({
            where: { id: { in: [...ids] }, tenantId: ctx.tenantId, state: { not: 'DISCONNECTING' } },
            data: { state: 'DISCONNECTING' },
        });
        return r.count;
    }

    /**
     * The calendar the recorded events and the cursor are about from now on.
     * Another one than before holds none of them: they go, and the next push
     * writes them there. Answers how many.
     */
    static async adoptCalendar(db: PrismaTx, ctx: Ctx, id: string, externalCalendarId: string): Promise<number> {
        const r = await db.calendarSyncedEvent.deleteMany({ where: { tenantId: ctx.tenantId, connectionId: id } });
        await db.calendarConnection.updateMany({ where: { id, tenantId: ctx.tenantId }, data: { externalCalendarId, syncCursor: null } });
        return r.count;
    }

    /** The member deleted this calendar, and the recorded events with it. Nothing changes for a feed that is about another one by now. */
    static async forgetCalendar(db: PrismaTx, ctx: Ctx, id: string, externalCalendarId: string): Promise<number> {
        const { count } = await db.calendarConnection.updateMany({
            where: { id, tenantId: ctx.tenantId, externalCalendarId },
            data: { externalCalendarId: null, syncCursor: null },
        });
        return count === 0 ? 0 : (await db.calendarSyncedEvent.deleteMany({ where: { tenantId: ctx.tenantId, connectionId: id } })).count;
    }

    /**
     * The read-back's cursor (Google's `syncToken`): on a CONNECTED row
     * only, and only when it differs (every connection write is audited by the
     * Prisma audit extension; an unchanged cursor writes nothing).
     */
    static async setCursor(db: PrismaTx, ctx: Ctx, id: string, syncCursor: string | null): Promise<number> {
        const r = await db.calendarConnection.updateMany({
            where: {
                id,
                tenantId: ctx.tenantId,
                state: 'CONNECTED',
                ...(syncCursor === null ? { syncCursor: { not: null } } : { OR: [{ syncCursor: null }, { syncCursor: { not: syncCursor } }] }),
            },
            data: { syncCursor },
        });
        return r.count;
    }

    /**
     * Whether the feed is in this state, and keep it so until the transaction ends: a run
     * records an event only while the feed is on, and a teardown ends only one being taken out.
     */
    static async holdInState(db: PrismaTx, ctx: Ctx, id: string, state: CalendarConnectionState): Promise<boolean> {
        const rows = await db.$queryRaw<unknown[]>`
            SELECT 1 FROM "pm"."CalendarConnection"
             WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId} AND "state" = ${state}::"pm"."CalendarConnectionState"
               FOR UPDATE`;
        return rows.length > 0;
    }

    /** The feeds that are on while their connection is being disconnected are taken out too. */
    static async takeOutOfEnding(db: PrismaTx, ctx: Ctx): Promise<number> {
        const r = await db.calendarConnection.updateMany({
            where: { tenantId: ctx.tenantId, state: 'CONNECTED', credential: { is: { revokedAt: null, disconnectRequestedAt: { not: null } } } },
            data: { state: 'DISCONNECTING' },
        });
        return r.count;
    }

    static async touchSynced(db: PrismaTx, ctx: Ctx, id: string, at: Date): Promise<void> {
        await db.calendarConnection.updateMany({ where: { id, tenantId: ctx.tenantId, state: 'CONNECTED' }, data: { lastSyncedAt: at } });
    }

    /** A feed's end, whatever its state; what is still recorded of its events goes with it. */
    static async deleteFeed(db: PrismaTx, ctx: Ctx, id: string): Promise<void> {
        await db.calendarConnection.deleteMany({ where: { id, tenantId: ctx.tenantId } });
    }

    // ─── Synced events ───────────────────────────────────────────────

    static async syncedEvents(db: PrismaTx, ctx: Ctx, connectionId: string): Promise<SyncedEventRow[]> {
        return db.calendarSyncedEvent.findMany({
            where: { tenantId: ctx.tenantId, connectionId },
            orderBy: { id: 'asc' },
            take: SYNCED_EVENTS_TAKE,
            select: syncedEventSelect,
        });
    }

    /** How many events each named connection's member deleted in their calendar (the section's "Resync"). */
    static async removedInCalendarCounts(db: PrismaTx, ctx: Ctx, connectionIds: readonly string[]): Promise<Map<string, number>> {
        if (connectionIds.length === 0) return new Map();
        const rows = await db.calendarSyncedEvent.groupBy({
            by: ['connectionId'],
            where: { tenantId: ctx.tenantId, connectionId: { in: [...connectionIds] }, state: 'REMOVED_IN_CALENDAR' },
            _count: { _all: true },
            orderBy: { connectionId: 'asc' },
        });
        return new Map(rows.map((r) => [r.connectionId, r._count._all]));
    }

    static async countSyncedEvents(db: PrismaTx, ctx: Ctx, connectionId: string): Promise<number> {
        return db.calendarSyncedEvent.count({ where: { tenantId: ctx.tenantId, connectionId } });
    }

    /**
     * Record an insert BEFORE it is sent (no remote id, `UNCONFIRMED`), so a
     * crash after the provider created the event leaves a row that the next
     * run looks up before it inserts again. False, and nothing recorded, for a
     * feed that is no longer on: its teardown reads the rows once, so none may
     * come after it.
     */
    static async recordUnconfirmed(
        db: PrismaTx,
        ctx: Ctx,
        data: { connectionId: string; kind: CalendarSyncedEventKind; sourceId: string; clientEventId: string; pushedDueDate: Date; contentHash: string },
    ): Promise<boolean> {
        if (!(await this.holdInState(db, ctx, data.connectionId, 'CONNECTED'))) return false;
        const source = data.kind === 'WORK_ITEM' ? { workItemId: data.sourceId } : { milestoneId: data.sourceId };
        const existing = await db.calendarSyncedEvent.findFirst({ where: { tenantId: ctx.tenantId, connectionId: data.connectionId, ...source }, select: { id: true } });
        if (existing) {
            await db.calendarSyncedEvent.update({
                where: { id: existing.id },
                data: { remoteEventId: '', pushedDueDate: data.pushedDueDate, contentHash: data.contentHash, state: 'FAILED', lastError: 'UNCONFIRMED' },
            });
            return true;
        }
        await db.calendarSyncedEvent.create({
            data: {
                tenantId: ctx.tenantId,
                connectionId: data.connectionId,
                kind: data.kind,
                ...source,
                clientEventId: data.clientEventId,
                pushedDueDate: data.pushedDueDate,
                contentHash: data.contentHash,
                state: 'FAILED',
                lastError: 'UNCONFIRMED',
            },
        });
        return true;
    }

    /** Record the provider's answer. False when the row is gone: a teardown took the event out meanwhile. */
    static async markPushed(
        db: PrismaTx,
        ctx: Ctx,
        where: { connectionId: string; kind: CalendarSyncedEventKind; sourceId: string },
        data: { remoteEventId: string; remoteVersion: string | null; pushedDueDate: Date; contentHash: string; at: Date },
    ): Promise<boolean> {
        const r = await db.calendarSyncedEvent.updateMany({
            where: { tenantId: ctx.tenantId, connectionId: where.connectionId, ...sourceOf(where) },
            data: {
                remoteEventId: data.remoteEventId,
                remoteVersion: data.remoteVersion,
                pushedDueDate: data.pushedDueDate,
                contentHash: data.contentHash,
                state: 'PUSHED',
                lastError: null,
                lastPushedAt: data.at,
            },
        });
        return r.count > 0;
    }

    static async markState(
        db: PrismaTx,
        ctx: Ctx,
        where: { connectionId: string; kind: CalendarSyncedEventKind; sourceId: string },
        state: CalendarSyncedEventState,
        lastError: 'UNCONFIRMED' | 'PROVIDER_ERROR' | 'NOT_FOUND' | 'REFUSED' | null,
    ): Promise<void> {
        await db.calendarSyncedEvent.updateMany({ where: { tenantId: ctx.tenantId, connectionId: where.connectionId, ...sourceOf(where) }, data: { state, lastError } });
    }

    /**
     * A day the member moved, applied (decision 225): the row records the
     * new day and the event's version; its content hash stays, so the next
     * push rewrites the event in Islestone's shape (all-day, its title and link).
     */
    static async recordReadBackApplied(
        db: PrismaTx,
        ctx: Ctx,
        where: { connectionId: string; kind: CalendarSyncedEventKind; sourceId: string },
        data: { pushedDueDate: Date; remoteVersion: string | null },
    ): Promise<void> {
        await db.calendarSyncedEvent.updateMany({
            where: { tenantId: ctx.tenantId, connectionId: where.connectionId, ...sourceOf(where) },
            data: { pushedDueDate: data.pushedDueDate, remoteVersion: data.remoteVersion, state: 'PUSHED', lastError: null },
        });
    }

    /** "Resync my calendar" (decision 232): the rows of events deleted in the calendar go, so the next push puts them back. */
    static async dropRemovedInCalendar(db: PrismaTx, ctx: Ctx, connectionId: string): Promise<number> {
        const r = await db.calendarSyncedEvent.deleteMany({ where: { tenantId: ctx.tenantId, connectionId, state: 'REMOVED_IN_CALENDAR' } });
        return r.count;
    }

    /** The row goes only after its remote event did. */
    static async drop(db: PrismaTx, ctx: Ctx, where: { connectionId: string; kind: CalendarSyncedEventKind; sourceId: string }): Promise<void> {
        await db.calendarSyncedEvent.deleteMany({ where: { tenantId: ctx.tenantId, connectionId: where.connectionId, ...sourceOf(where) } });
    }

    /** The teardown's last rows, once nothing can reach their events (a refused token or none). */
    static async dropAll(db: PrismaTx, ctx: Ctx, connectionId: string): Promise<number> {
        const r = await db.calendarSyncedEvent.deleteMany({ where: { tenantId: ctx.tenantId, connectionId } });
        return r.count;
    }

    // ─── What a member's calendar names ──────────────────────────────

    /** A milestone's name and its project's key (the read-back's notification), of live projects the member still sees (8.4b). */
    static async milestoneLabel(db: PrismaTx, ctx: Ctx, v: ProjectVisibility, milestoneId: string): Promise<{ name: string; keyPrefix: string } | null> {
        const m = await db.milestone.findFirst({
            where: { id: milestoneId, tenantId: ctx.tenantId, project: projectRowVisibilityWhere(v, { includeArchived: true }) },
            select: { name: true, project: { select: { keyPrefix: true } } },
        });
        return m ? { name: m.name, keyPrefix: m.project.keyPrefix } : null;
    }

    /** The key prefixes of the named projects (an event's link). */
    static async projectKeys(db: PrismaTx, ctx: Ctx, projectIds: readonly string[]): Promise<Map<string, string>> {
        if (projectIds.length === 0) return new Map();
        const rows = await db.project.findMany({
            where: { tenantId: ctx.tenantId, id: { in: [...projectIds] }, deletedAt: null, archivedAt: null },
            orderBy: { id: 'asc' },
            take: projectIds.length,
            select: { id: true, keyPrefix: true },
        });
        return new Map(rows.map((r) => [r.id, r.keyPrefix]));
    }
}

function sourceOf(where: { kind: CalendarSyncedEventKind; sourceId: string }) {
    return where.kind === 'WORK_ITEM' ? { workItemId: where.sourceId } : { milestoneId: where.sourceId };
}
