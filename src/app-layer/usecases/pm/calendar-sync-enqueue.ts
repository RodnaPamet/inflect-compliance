/**
 * Queueing calendar sync runs and teardowns (Islestone module A18a; Islestone's
 * `calendar-sync-enqueue.ts`, sub-phase 3.3b, same licensor; its decision 233:
 * a change reaches a member's calendar within about a minute).
 *
 * A writer says, inside its transaction, whose calendar its change may show
 * (`syncCalendars`): the people it names (an item's assignee before and after),
 * the items it changed (their assignees, deleted items included), or the whole
 * workspace (a milestone or a project). What one transaction gathers is read
 * and queued once, after it commits (`deferAfterCommit`): a rolled-back change
 * queues nothing, and a queue that fails never undoes a change (the dispatcher
 * queues it within a quarter of an hour). While the deployment's switch is
 * closed nothing is gathered, so a write costs nothing.
 *
 * Job ids are colon-free and bucketed (a minute for a run, a quarter hour for
 * a teardown), so a burst of writes queues one run per connection.
 */
import { CalendarSyncRepository } from '@/app-layer/repositories/pm/CalendarSyncRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { logger } from '@/lib/observability/logger';
import { isPmCalendarSyncOpen } from '@/lib/pm/calendar-sync/switch';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { deferAfterCommit } from '@/lib/pm/live/collector';

/** At most this many connections are queued by one change; the dispatcher covers the rest within a quarter of an hour. */
export const WORKSPACE_ENQUEUE_CAP = 500;

export function syncJobId(connectionId: string, now: number = Date.now()): string {
    return `pm-calendar-sync-${connectionId}-${Math.floor(now / 60_000)}`;
}

export function teardownJobId(connectionId: string, now: number = Date.now()): string {
    return `pm-calendar-teardown-${connectionId}-${Math.floor(now / 900_000)}`;
}

const asError = (err: unknown) => (err instanceof Error ? err : new Error(String(err)));

/** Queue a run of each named connection. Never throws: the dispatcher queues what could not be. */
export async function enqueueConnectionSync(tenantId: string, connectionIds: readonly string[], now: number = Date.now()): Promise<void> {
    if (connectionIds.length === 0) return;
    try {
        const { enqueue } = await import('@/app-layer/jobs/queue');
        for (const connectionId of connectionIds) {
            await enqueue('pm-calendar-sync-connection', { tenantId, connectionId }, { jobId: syncJobId(connectionId, now) });
        }
    } catch (err) {
        logger.warn('a calendar job could not be queued; the dispatcher will queue it', { component: 'pm-calendar-sync', job: 'pm-calendar-sync-connection', err: asError(err) });
    }
}

/** Queue the teardown of each named connection. Never throws, as above. */
export async function enqueueTeardowns(tenantId: string, connectionIds: readonly string[], now: number = Date.now()): Promise<void> {
    if (connectionIds.length === 0) return;
    try {
        const { enqueue } = await import('@/app-layer/jobs/queue');
        for (const connectionId of connectionIds) {
            await enqueue('pm-calendar-teardown', { tenantId, connectionId }, { jobId: teardownJobId(connectionId, now) });
        }
    } catch (err) {
        logger.warn('a calendar job could not be queued; the dispatcher will queue it', { component: 'pm-calendar-sync', job: 'pm-calendar-teardown', err: asError(err) });
    }
}

/** Whose calendars a change may show. */
export type CalendarScope = { userIds: ReadonlyArray<string | null | undefined> } | { workItemIds: readonly string[] } | 'workspace';

interface Gathered {
    userIds: Set<string>;
    workItemIds: Set<string>;
    workspace: boolean;
}

/** What each open transaction gathered, by its client: one read and one queueing per commit. */
const GATHERED = new WeakMap<object, Gathered>();

/** The change being made in `db` may show in these calendars: queue their runs once it commits. */
export function syncCalendars(db: PrismaTx, ctx: RequestContext, scope: CalendarScope): void {
    if (!isPmCalendarSyncOpen()) return;
    const known = GATHERED.get(db);
    const gathered = known ?? { userIds: new Set<string>(), workItemIds: new Set<string>(), workspace: false };
    if (scope === 'workspace') gathered.workspace = true;
    else if ('userIds' in scope) for (const id of scope.userIds) { if (id) gathered.userIds.add(id); }
    else for (const id of scope.workItemIds) gathered.workItemIds.add(id);
    if (known || (!gathered.workspace && gathered.userIds.size === 0 && gathered.workItemIds.size === 0)) return;
    if (deferAfterCommit(db, ctx.tenantId, () => enqueueGathered(ctx, gathered))) GATHERED.set(db, gathered);
}

async function enqueueGathered(ctx: RequestContext, gathered: Gathered): Promise<void> {
    const ids = await runInPmReadContext(ctx, async (db) => {
        if (gathered.workspace) return CalendarSyncRepository.connectionIdsInState(db, ctx, ['CONNECTED'], WORKSPACE_ENQUEUE_CAP);
        const [people, assignees] = [
            await CalendarSyncRepository.connectedOfUsers(db, ctx, [...gathered.userIds].slice(0, WORKSPACE_ENQUEUE_CAP)),
            await CalendarSyncRepository.connectedOfAssignees(db, ctx, [...gathered.workItemIds].slice(0, WORKSPACE_ENQUEUE_CAP)),
        ];
        return [...people, ...assignees];
    });
    await enqueueConnectionSync(ctx.tenantId, [...new Set(ids.map((r) => r.id))]);
}
