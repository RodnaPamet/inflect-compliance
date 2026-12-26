/**
 * One connection's run, the teardown and the workspace's dispatch (Islestone
 * module A18a; Islestone's `calendar-sync-run.ts`, sub-phase 3.3b, same
 * licensor; its ADR 0011 §1 to §3 and §8 and owner decisions 226 to 229, 233
 * and 239). Run by the `pm-calendar-…` jobs as the workspace's system user;
 * none does anything while the deployment's switch is closed.
 *
 * THE RUN. The member is re-resolved when it runs (`resolveMemberContext`; a
 * member who left or is no longer active gets the teardown, never a system
 * context), and one function, `generateDesiredEvents`, produces what their
 * calendar should hold under THEIR permissions: their open items assigned to
 * them due from 30 days ago to a year ahead (at most 1,000), and the dated
 * milestones in the same window of the live, visible, unarchived projects
 * where they have an open assigned item (at most 200), each carrying exactly a
 * title, a due date and one absolute link (decision 229). The pure diff
 * (`reconcileSyncedEvents`) is applied through the provider's writer. Before
 * it, the calendar is read back (A18b, `calendar-read-back.ts`): a day the member
 * moved is applied or refused first, so the push never overwrites a change it
 * has not read and puts a refused one back in the same run. A connection whose
 * calendar is being made again gets its new calendar here.
 *
 * THE ORDER OF WRITES. An insert is recorded BEFORE it is sent (no remote id),
 * then confirmed; so a crash after the provider created the event leaves a row
 * that the next run looks up and adopts, never a second event. A remote delete
 * that fails keeps its row (PENDING_DELETE) for the next run. A failure of the
 * CONNECTION (a refused token, a throttle) stops the run: a refusal is terminal
 * (REVOKED, the token destroyed, audited once as the system user; a revoked
 * connection is not run again), a throttle is not.
 *
 * THE TEARDOWN (decision 239): every recorded event deleted remotely first,
 * then the Islestone calendar only if it is empty, then the token destroyed
 * with the connection, after its rows. A token the provider refuses cannot
 * delete anything: the teardown then finishes locally, and the member's copy
 * tells them to remove the Islestone calendar themselves. It writes nothing
 * else in Islestone and never calls Google's revoke endpoint (decision 236).
 *
 * THE DISPATCH, every quarter of an hour for one workspace: a run per live
 * connection and a teardown per connection being disconnected. Islestone's
 * sweeps every workspace at once; a module's job runs for one, so Platform's
 * `module-quarter-hour-dispatch` enqueues this one per workspace.
 */
import { buildTenantSystemJobContext, resolveMemberContext } from '@/app-layer/context-system';
import { reconcileSyncedEvents, teardownActions, type DesiredSyncedEvent, type RecordedSyncedEvent, type SyncAction } from '@/app-layer/domain/pm/calendar-sync';
import { formatKey } from '@/app-layer/domain/pm/work-item-key';
import { IntegrationAuthError, IntegrationRateLimitedError } from '@/app-layer/integrations/http-resilience';
import { CalendarGoneError } from '@/app-layer/integrations/providers/pm-calendar/errors';
import { providerRequests } from '@/app-layer/integrations/providers/pm-calendar/provider-http';
import { readerFor } from '@/app-layer/integrations/providers/pm-calendar/reader';
import { connectionTokens, parseCalendarToken } from '@/app-layer/integrations/providers/pm-calendar/token';
import { writerFor, type CalendarWriter } from '@/app-layer/integrations/providers/pm-calendar/writer';
import { appLink } from '@/app-layer/notifications/app-link';
import { mayConnectCalendar } from '@/app-layer/policies/pm/calendar-sync';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { CalendarSyncRepository, type SyncedEventRow } from '@/app-layer/repositories/pm/CalendarSyncRepository';
import { MilestoneRepository } from '@/app-layer/repositories/pm/MilestoneRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import { internal } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { recordCalendarSyncOutcome, type CalendarSyncOutcome } from '@/lib/pm/calendar-sync/metrics';
import { isPmCalendarSyncOpen } from '@/lib/pm/calendar-sync/switch';
import { CALENDAR_SYNC_FUTURE_DAYS, CALENDAR_SYNC_ITEM_LIMIT, CALENDAR_SYNC_MILESTONE_LIMIT, CALENDAR_SYNC_PAST_DAYS } from '@/lib/pm/calendar-sync/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';

import { dueToday } from './bells';
import { readBackCalendar, type ReadBackResult } from './calendar-read-back';
import { enqueueConnectionSync, enqueueTeardowns } from './calendar-sync-enqueue';
import { providerReach, providerStanding } from './calendar-sync-settings';
import { markCalendarRemoved, markRevoked } from './calendar-sync-state';
import { holdsPmKey } from './policy';

const DAY_MS = 86_400_000;
/** The most connections of each kind one dispatch of a workspace queues. */
export const DISPATCH_CAP = 5_000;
/** The most projects whose milestones one member's calendar reads. */
const PROJECTS_TAKE = 1_000;

/** The push window (decision 226): from 30 days ago to a year ahead of today in `NOTIFICATIONS_TZ`, date-only. */
export function syncWindow(now: Date = new Date()): { from: Date; to: Date } {
    const today = dueToday(now);
    return { from: new Date(today.getTime() - CALENDAR_SYNC_PAST_DAYS * DAY_MS), to: new Date(today.getTime() + CALENDAR_SYNC_FUTURE_DAYS * DAY_MS) };
}

const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/**
 * What the member's calendar should hold, under their own permissions: the
 * one generation path (no second query decides what leaves Islestone). A
 * member without `pm_work_items.view` gets nothing; one without `pm_projects.view`
 * gets no milestones.
 */
export async function generateDesiredEvents(member: RequestContext, slug: string, now: Date = new Date()): Promise<{ events: DesiredSyncedEvent[]; itemsInWindow: number }> {
    if (!mayConnectCalendar(member)) return { events: [], itemsInWindow: 0 };
    const window = syncWindow(now);
    return runInPmReadContext(member, async (db) => {
        const v = await visibleProjects(member, db);
        const items = await WorkItemRepository.listAssignedForCalendarSync(db, member, v, member.userId, { ...window, take: CALENDAR_SYNC_ITEM_LIMIT + 1 });
        const itemsInWindow = items.length > CALENDAR_SYNC_ITEM_LIMIT ? await WorkItemRepository.countAssignedForCalendarSync(db, member, v, member.userId, window) : items.length;
        const events: DesiredSyncedEvent[] = items.slice(0, CALENDAR_SYNC_ITEM_LIMIT).map((i) => ({
            kind: 'WORK_ITEM',
            sourceId: i.id,
            title: i.title,
            dueDate: dayOf(i.dueDate!),
            link: appLink(`/t/${slug}/pm/work-items/${formatKey(i.project.keyPrefix, i.number)}`),
        }));
        if (holdsPmKey(member, 'pm_projects', 'view')) {
            const projectIds = await WorkItemRepository.projectsWithOpenAssigned(db, member, v, member.userId, PROJECTS_TAKE);
            const milestones = await MilestoneRepository.datedInWindow(db, member, projectIds, window.from, window.to, CALENDAR_SYNC_MILESTONE_LIMIT);
            const keys = await CalendarSyncRepository.projectKeys(db, member, [...new Set(milestones.map((m) => m.projectId))]);
            for (const m of milestones) {
                const key = keys.get(m.projectId);
                if (!key || !m.dueDate) continue;
                events.push({ kind: 'MILESTONE', sourceId: m.id, title: m.name, dueDate: dayOf(m.dueDate), link: appLink(`/t/${slug}/pm/projects/${key}/milestones/${m.id}`) });
            }
        }
        return { events, itemsInWindow };
    });
}

function recorded(rows: readonly SyncedEventRow[]): RecordedSyncedEvent[] {
    return rows.map((r) => ({
        kind: r.kind,
        sourceId: (r.kind === 'WORK_ITEM' ? r.workItemId : r.milestoneId) ?? '',
        remoteEventId: r.remoteEventId,
        contentHash: r.contentHash,
        pushedDueDate: dayOf(r.pushedDueDate),
        state: r.state,
    }));
}

function isConnectionLevel(err: unknown): boolean {
    return err instanceof IntegrationAuthError || err instanceof IntegrationRateLimitedError || err instanceof CalendarGoneError;
}

export interface ApplyCounts {
    inserted: number;
    patched: number;
    deleted: number;
    pushFailures: number;
    deleteFailures: number;
}

/**
 * Apply the diff's actions one at a time. One event's failure is recorded on
 * its row and the rest go on; a connection's failure propagates.
 */
export async function applySyncActions(
    sys: RequestContext,
    connection: { id: string; calendarId: string },
    writer: CalendarWriter,
    actions: readonly SyncAction[],
): Promise<ApplyCounts> {
    const counts: ApplyCounts = { inserted: 0, patched: 0, deleted: 0, pushFailures: 0, deleteFailures: 0 };
    const at = (kind: 'WORK_ITEM' | 'MILESTONE', sourceId: string) => ({ connectionId: connection.id, kind, sourceId });
    for (const action of actions) {
        try {
            if (action.kind === 'insert') {
                const where = at(action.event.kind, action.event.sourceId);
                const pushedDueDate = new Date(`${action.event.dueDate}T00:00:00.000Z`);
                // guardrail-allow: n+1 — one row per pushed event, written around its own provider call (bounded by the run's 1,200 events).
                await runInPmContext(sys, (db) =>
                    CalendarSyncRepository.recordUnconfirmed(db, sys, { ...where, clientEventId: action.clientEventId, pushedDueDate, contentHash: action.contentHash }),
                );
                let remote: { remoteEventId: string; remoteVersion: string | null } | null = null;
                if (action.lookupFirst) {
                    const found = await writer.find(connection.calendarId, action.clientEventId);
                    if (found) {
                        const patched = await writer.patch(connection.calendarId, found.remoteEventId, action.clientEventId, action.event, { restore: found.cancelled });
                        if (patched !== 'gone') remote = { remoteEventId: found.remoteEventId, remoteVersion: patched.remoteVersion };
                    }
                }
                remote ??= await writer.insert(connection.calendarId, action.clientEventId, action.event);
                // Confirmed at once: every step between the provider's write and this one widens the window a crash leaves unconfirmed.
                await runInPmContext(sys, (db) =>
                    CalendarSyncRepository.markPushed(db, sys, where, { ...remote!, pushedDueDate, contentHash: action.contentHash, at: new Date() }),
                );
                counts.inserted += 1;
            } else if (action.kind === 'patch') {
                const where = at(action.event.kind, action.event.sourceId);
                const pushedDueDate = new Date(`${action.event.dueDate}T00:00:00.000Z`);
                const patched = await writer.patch(connection.calendarId, action.remoteEventId, action.clientEventId, action.event);
                const remote = patched === 'gone' ? await writer.insert(connection.calendarId, action.clientEventId, action.event) : { remoteEventId: action.remoteEventId, remoteVersion: patched.remoteVersion };
                await runInPmContext(sys, (db) => CalendarSyncRepository.markPushed(db, sys, where, { ...remote, pushedDueDate, contentHash: action.contentHash, at: new Date() }));
                counts.patched += 1;
            } else {
                const where = at(action.sourceKind, action.sourceId);
                let remoteEventId = action.remoteEventId;
                if (!remoteEventId) remoteEventId = (await writer.find(connection.calendarId, action.clientEventId))?.remoteEventId ?? '';
                if (remoteEventId) await writer.remove(connection.calendarId, remoteEventId);
                // ONLY NOW: the row is the one record that the event existed.
                await runInPmContext(sys, (db) => CalendarSyncRepository.drop(db, sys, where));
                counts.deleted += 1;
            }
        } catch (err) {
            if (isConnectionLevel(err)) throw err;
            if (action.kind === 'delete') {
                await runInPmContext(sys, (db) => CalendarSyncRepository.markState(db, sys, at(action.sourceKind, action.sourceId), 'PENDING_DELETE', 'PROVIDER_ERROR'));
                counts.deleteFailures += 1;
            } else {
                await runInPmContext(sys, (db) => CalendarSyncRepository.markState(db, sys, at(action.event.kind, action.event.sourceId), 'FAILED', 'PROVIDER_ERROR'));
                counts.pushFailures += 1;
            }
            logger.warn('a calendar event could not be written', {
                component: 'pm-calendar-sync',
                tenantId: sys.tenantId,
                action: action.kind,
                status: (err as { status?: unknown })?.status ?? null,
            });
        }
    }
    return counts;
}

export interface CalendarSyncResult {
    outcome: CalendarSyncOutcome;
    counts?: ApplyCounts;
    itemsInWindow?: number;
    /** What the read-back found, when it ran (A18b). */
    readBack?: ReadBackResult;
}

/** Move a connection to DISCONNECTING and queue its teardown (a member gone, the switch off, the consent withdrawn). */
async function startTeardown(sys: RequestContext, connectionId: string): Promise<void> {
    await runInPmContext(sys, (db) => CalendarSyncRepository.markDisconnecting(db, sys, [connectionId]));
    await enqueueTeardowns(sys.tenantId, [connectionId]);
}

/** One connection's run (`pm-calendar-sync-connection`). */
export async function runCalendarSync(input: { tenantId: string; connectionId: string }, opts: { now?: Date } = {}): Promise<CalendarSyncResult> {
    if (!isPmCalendarSyncOpen()) return { outcome: 'nothing' };
    const now = opts.now ?? new Date();
    const sys = await buildTenantSystemJobContext({ tenantId: input.tenantId, job: 'pm-calendar-sync-connection' });
    const { connection, syncEnabled } = await runInPmReadContext(sys, async (db) => ({
        connection: await CalendarSyncRepository.connection(db, sys, input.connectionId),
        syncEnabled: (await CalendarSyncRepository.settings(db, sys))?.syncEnabled ?? false,
    }));
    if (!connection || connection.state !== 'CONNECTED') return { outcome: 'nothing' };
    const { provider } = connection;

    // The workspace's switch, the provider's app and Microsoft's consent: any
    // one gone, and the connection is torn down.
    const standing = syncEnabled ? await providerStanding(sys, provider) : null;
    const member = standing?.usable ? await resolveMemberContext({ tenantId: input.tenantId, userId: connection.userId, job: 'pm-calendar-sync-connection', discriminator: connection.id }) : null;
    if (!standing?.usable || !member?.tenantSlug) {
        // A member who left or is no longer active, or sync no longer allowed:
        // the teardown, never a run under a system context.
        await startTeardown(sys, connection.id);
        return { outcome: 'nothing' };
    }

    const token = parseCalendarToken(await runInPmReadContext(sys, (db) => CalendarSyncRepository.tokenOf(db, sys, connection.id)));
    if (!token) {
        recordCalendarSyncOutcome({ provider, outcome: 'failed' });
        return { outcome: 'failed' };
    }

    try {
        const tokens = connectionTokens(token, {
            provider,
            entraTenantId: standing.entraTenantId,
            now: () => now.getTime(),
            persist: (rotated) => runInPmContext(sys, (db) => CalendarSyncRepository.setToken(db, sys, connection.id, JSON.stringify(rotated))).then(() => undefined),
        });
        const writer = writerFor(provider, providerRequests(provider, tokens));
        let calendarId = connection.externalCalendarId;
        if (!calendarId) {
            // "Recreate" (A18b) put the connection back without a calendar: the run makes it.
            const created = (await writer.createCalendar()).calendarId;
            await runInPmContext(sys, (db) => CalendarSyncRepository.setCalendarId(db, sys, connection.id, created));
            calendarId = created;
        }
        const window = syncWindow(now);
        const readBack = await readBackCalendar({
            sys,
            member,
            connection: { id: connection.id, provider, calendarId, syncCursor: connection.syncCursor },
            reader: readerFor(provider, tokens),
            window: { from: dayOf(window.from), to: dayOf(window.to) },
        });
        if (readBack.outcome === 'calendar_removed') {
            recordCalendarSyncOutcome({ provider, outcome: 'calendar_removed' });
            return { outcome: 'calendar_removed', readBack };
        }
        const generated = await generateDesiredEvents({ ...member, actorType: 'JOB' }, member.tenantSlug, now);
        const rows = await runInPmReadContext(sys, (db) => CalendarSyncRepository.syncedEvents(db, sys, connection.id));
        const actions = reconcileSyncedEvents({ identity: { tenantId: input.tenantId, connectionId: connection.id }, desired: generated.events, existing: recorded(rows) });
        const counts = await applySyncActions(sys, { id: connection.id, calendarId }, writer, actions);
        // Stamped only by a run that wrote to the calendar: a quiet run every
        // quarter hour changes nothing.
        if (actions.length > 0) await runInPmContext(sys, (db) => CalendarSyncRepository.touchSynced(db, sys, connection.id, now));
        const outcome: CalendarSyncOutcome = counts.pushFailures + counts.deleteFailures > 0 ? 'failed' : actions.length > 0 ? 'pushed' : 'nothing';
        recordCalendarSyncOutcome({ provider, outcome });
        return { outcome, counts, itemsInWindow: generated.itemsInWindow, readBack };
    } catch (err) {
        if (err instanceof CalendarGoneError) {
            await markCalendarRemoved(sys, connection);
            recordCalendarSyncOutcome({ provider, outcome: 'calendar_removed' });
            return { outcome: 'calendar_removed' };
        }
        if (err instanceof IntegrationAuthError) {
            await markRevoked(sys, connection, err);
            recordCalendarSyncOutcome({ provider, outcome: 'revoked' });
            logger.warn('calendar connection revoked by the provider; it will not run again until reconnected', { component: 'pm-calendar-sync', tenantId: input.tenantId, provider, httpStatus: err.status });
            return { outcome: 'revoked' };
        }
        if (err instanceof IntegrationRateLimitedError && err.lastStatus === 429) {
            recordCalendarSyncOutcome({ provider, outcome: 'throttled' });
            logger.warn('calendar sync throttled by the provider', { component: 'pm-calendar-sync', tenantId: input.tenantId, provider });
            return { outcome: 'throttled' };
        }
        recordCalendarSyncOutcome({ provider, outcome: 'failed' });
        throw err;
    }
}

export type TeardownOutcome = 'torn_down' | 'pending' | 'nothing';

/** A connection's teardown (`pm-calendar-teardown`, decision 239). */
export async function runCalendarTeardown(input: { tenantId: string; connectionId: string }, opts: { now?: Date } = {}): Promise<{ outcome: TeardownOutcome; deleted: number; remaining: number }> {
    const nothing = { outcome: 'nothing' as const, deleted: 0, remaining: 0 };
    // Closed, no provider is called: the row waits, its token encrypted, until the switch opens again.
    if (!isPmCalendarSyncOpen()) return nothing;
    const now = opts.now ?? new Date();
    const sys = await buildTenantSystemJobContext({ tenantId: input.tenantId, job: 'pm-calendar-teardown' });
    const state = await runInPmReadContext(sys, async (db) => {
        const connection = await CalendarSyncRepository.connection(db, sys, input.connectionId);
        if (!connection || connection.state !== 'DISCONNECTING') return null;
        return {
            connection,
            token: parseCalendarToken(await CalendarSyncRepository.tokenOf(db, sys, input.connectionId)),
            rows: await CalendarSyncRepository.syncedEvents(db, sys, input.connectionId),
        };
    });
    if (!state) return nothing;
    const { connection, token, rows } = state;
    const { provider } = connection;

    let deleted = 0;
    // Asked without the consent: withdrawn, it stops the push, but what was pushed is still removed.
    const reach = token && connection.externalCalendarId ? await providerReach(sys, provider) : null;
    let reachable = reach !== null;
    if (reach && token && connection.externalCalendarId) {
        const calendarId = connection.externalCalendarId;
        try {
            const tokens = connectionTokens(token, {
                provider,
                entraTenantId: reach.entraTenantId,
                now: () => now.getTime(),
                persist: (rotated) => runInPmContext(sys, (db) => CalendarSyncRepository.setToken(db, sys, connection.id, JSON.stringify(rotated), true)).then(() => undefined),
            });
            const writer = writerFor(provider, providerRequests(provider, tokens));
            const counts = await applySyncActions(sys, { id: connection.id, calendarId }, writer, teardownActions({ tenantId: input.tenantId, connectionId: connection.id }, recorded(rows)));
            deleted = counts.deleted;
            if (counts.deleteFailures > 0) {
                // Rows kept (PENDING_DELETE); the queue, then the dispatcher, try again.
                recordCalendarSyncOutcome({ provider, outcome: 'failed' });
                throw internal(`${counts.deleteFailures} calendar event(s) could not be removed yet.`);
            }
            await writer.deleteCalendarIfEmpty(calendarId);
        } catch (err) {
            if (err instanceof IntegrationRateLimitedError && err.lastStatus === 429) {
                recordCalendarSyncOutcome({ provider, outcome: 'throttled' });
                return { outcome: 'pending', deleted, remaining: rows.length - deleted };
            }
            if (!(err instanceof IntegrationAuthError) && !(err instanceof CalendarGoneError)) throw err;
            // The provider refused the token, or the calendar is gone with its
            // events: nothing more can, or need, be removed remotely.
            reachable = false;
        }
    }
    // Then the token, with the connection, after its rows.
    const left = await runInPmContext(sys, async (db) => {
        // The rows nothing can reach any more (a refused token): their events stay in the member's calendar.
        const dropped = await CalendarSyncRepository.dropAll(db, sys, connection.id);
        await CalendarSyncRepository.deleteConnection(db, sys, connection.id);
        return dropped;
    });
    recordCalendarSyncOutcome({ provider, outcome: 'torn_down' });
    logger.info('calendar connection torn down', { component: 'pm-calendar-sync', tenantId: input.tenantId, provider, deleted, unreachable: reachable ? 0 : left });
    return { outcome: 'torn_down', deleted, remaining: 0 };
}

/**
 * One workspace's quarter hour (`pm-calendar-sync-dispatch`): a run per
 * CONNECTED connection and a teardown per connection being disconnected, at
 * most `DISPATCH_CAP` of each; job ids bucketed per minute and quarter hour.
 */
export async function dispatchCalendarSync(ctx: RequestContext, now: Date = new Date()): Promise<{ runs: number; teardowns: number }> {
    if (!isPmCalendarSyncOpen()) return { runs: 0, teardowns: 0 };
    const { runs, teardowns } = await runInPmReadContext(ctx, async (db) => ({
        runs: await CalendarSyncRepository.connectionIdsInState(db, ctx, ['CONNECTED'], DISPATCH_CAP),
        teardowns: await CalendarSyncRepository.connectionIdsInState(db, ctx, ['DISCONNECTING'], DISPATCH_CAP),
    }));
    await enqueueConnectionSync(ctx.tenantId, runs.map((r) => r.id), now.getTime());
    await enqueueTeardowns(ctx.tenantId, teardowns.map((r) => r.id), now.getTime());
    return { runs: runs.length, teardowns: teardowns.length };
}
