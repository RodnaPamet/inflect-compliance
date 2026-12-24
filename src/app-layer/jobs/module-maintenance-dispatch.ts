/**
 * The nightly fan-out of the modules' maintenance jobs (Islestone module A2d).
 *
 * A module's job runs for one workspace and only while that workspace holds
 * the module (`readModuleJobAdmission`, which refuses a payload naming no
 * workspace), so a module cannot schedule a sweep of its own. This Platform
 * job, scheduled once a night, enqueues each module's `nightlyJobs` once for
 * every live workspace holding the module now, with that workspace's id. The
 * job id names the job, the workspace and the day's bucket
 * (`DAILY_BUCKET_MS`, the nightly cron's period), so a second pass the same
 * day enqueues nothing, and the module job's own admission is asked again
 * when it runs.
 *
 * A job people read as it lands (a due reminder) names a local time in its
 * manifest (`nightlyJobTimes`): it is enqueued by the same pass, delayed until
 * the clock in `NOTIFICATIONS_TZ` next reads that time. A second, zoned
 * schedule would not do: two of its firings on either side of a clock change
 * are 23 hours apart and can share the day's bucket, which drops one.
 */
import { env } from '@/env';
import { GRANTED_MODULE_MANIFESTS } from '@/lib/modules/registry';
import { listWorkspacesHoldingModule } from '@/lib/server/module-grants.server';
import { logger } from '@/lib/observability/logger';
import { localDateOf, parseLocalDate, zonedTimeToUtc } from '@/lib/tasks/deadline';

import { DAILY_BUCKET_MS, dispatchJobId, fanOut } from './fan-out';
import { enqueue } from './queue';
import type { JobName } from './types';

export interface ModuleMaintenanceDispatchResult {
    /** Enqueued (a job BullMQ already held for the day included). */
    enqueued: number;
    /** Enqueues that threw; the pass continued past each. */
    failed: number;
    workspaces: number;
    /** Modules whose workspaces past the bound were not all enqueued. */
    truncated: string[];
}

/** Milliseconds from `now` until the clock in `timeZone` next reads `time` (`HH:MM`). */
export function delayUntilLocalTime(time: string, now: Date, timeZone: string): number {
    const [, hour, minute] = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time) ?? [];
    if (hour === undefined) throw new RangeError(`Not a time of day: ${time}`);
    // Today's, else tomorrow's. The third pass is for a 25-hour day, on which 24 hours from now may still be today.
    for (const daysAhead of [0, 1, 2]) {
        const day = parseLocalDate(localDateOf(new Date(now.getTime() + daysAhead * DAILY_BUCKET_MS), timeZone))!;
        const delay = zonedTimeToUtc({ ...day, hour: Number(hour), minute: Number(minute) }, timeZone).getTime() - now.getTime();
        if (delay >= 0) return delay;
    }
    throw new RangeError(`No ${time} within two days in ${timeZone}`);
}

export async function runModuleMaintenanceDispatch(now: Date = new Date()): Promise<ModuleMaintenanceDispatchResult> {
    const work: Array<{ job: string; tenantId: string; delay: number }> = [];
    const result: ModuleMaintenanceDispatchResult = { enqueued: 0, failed: 0, workspaces: 0, truncated: [] };
    for (const [module, manifest] of Object.entries(GRANTED_MODULE_MANIFESTS)) {
        const jobs = manifest.nightlyJobs ?? [];
        if (jobs.length === 0) continue;
        // guardrail-allow: n+1 — one bounded read per module that declares nightly jobs (a handful).
        const { tenantIds, truncated } = await listWorkspacesHoldingModule(manifest.id);
        if (truncated) result.truncated.push(module);
        result.workspaces += tenantIds.length;
        for (const job of jobs) {
            const time = manifest.nightlyJobTimes?.[job];
            const delay = time ? delayUntilLocalTime(time, now, env.NOTIFICATIONS_TZ) : 0;
            for (const tenantId of tenantIds) work.push({ job, tenantId, delay });
        }
    }
    const { dispatched, failed } = await fanOut(
        work,
        'module-maintenance',
        (w) => ({ tenantId: w.tenantId, job: w.job }),
        (w) =>
            enqueue(w.job as JobName, { tenantId: w.tenantId } as never, {
                jobId: dispatchJobId(w.job, w.tenantId, DAILY_BUCKET_MS, now.getTime()),
                ...(w.delay > 0 ? { delay: w.delay } : {}),
            }),
    );
    result.enqueued = dispatched;
    result.failed = failed;
    if (result.truncated.length > 0) logger.warn('module maintenance: workspaces past the bound were not enqueued', { component: 'jobs', modules: result.truncated });
    // Nothing got out at all: reporting success would claim a pass that did nothing.
    if (failed > 0 && dispatched === 0) throw new Error(`module-maintenance-dispatch: all ${failed} enqueues failed`);
    return result;
}
