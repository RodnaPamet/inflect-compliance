/**
 * The quarter-hour fan-out of the modules' jobs (Islestone module A18a).
 *
 * The nightly pass's twin (`module-maintenance-dispatch.ts`) for work that
 * cannot wait a day: a module's job runs for one workspace, so a module cannot
 * schedule a sweep of its own. This Platform job enqueues each manifest's
 * `quarterHourlyJobs` once for every live workspace holding the module now,
 * with that workspace's id; the module job's own admission is asked again when
 * it runs. The job id carries the quarter hour (`QUARTER_HOUR_BUCKET_MS`, the
 * cron's period), so a second pass in it enqueues nothing.
 *
 * Each such job names the deployment's switch that opens it. Closed, the job
 * is passed over before anything is read, so a module whose every job is
 * closed pays one environment read a quarter of an hour. `ALWAYS` waits on no
 * switch: work a module must finish wherever it runs (PM's automation, A35b).
 */
import { env } from '@/env';
import type { ModuleDeploymentSwitch } from '@/lib/modules/manifest-types';
import { GRANTED_MODULE_MANIFESTS } from '@/lib/modules/registry';
import { listWorkspacesHoldingModule } from '@/lib/server/module-grants.server';
import { logger } from '@/lib/observability/logger';

import { dispatchJobId, fanOut, QUARTER_HOUR_BUCKET_MS } from './fan-out';
import type { ModuleMaintenanceDispatchResult } from './module-maintenance-dispatch';
import { enqueue } from './queue';
import type { JobName } from './types';

const isOpen = (name: ModuleDeploymentSwitch | 'ALWAYS') => name === 'ALWAYS' || env[name] === '1';

export async function runModuleQuarterHourDispatch(now: Date = new Date()): Promise<ModuleMaintenanceDispatchResult> {
    const work: Array<{ job: string; tenantId: string }> = [];
    const result: ModuleMaintenanceDispatchResult = { enqueued: 0, failed: 0, workspaces: 0, truncated: [] };
    for (const [module, manifest] of Object.entries(GRANTED_MODULE_MANIFESTS)) {
        const jobs = Object.entries(manifest.quarterHourlyJobs ?? {}).filter(([, name]) => isOpen(name));
        if (jobs.length === 0) continue;
        // guardrail-allow: n+1 — one bounded read per module that declares an open quarter-hour job (a handful).
        const { tenantIds, truncated } = await listWorkspacesHoldingModule(manifest.id);
        if (truncated) result.truncated.push(module);
        result.workspaces += tenantIds.length;
        for (const [job] of jobs) for (const tenantId of tenantIds) work.push({ job, tenantId });
    }
    if (work.length === 0) return result;
    const { dispatched, failed } = await fanOut(
        work,
        'module-quarter-hour',
        (w) => ({ tenantId: w.tenantId, job: w.job }),
        (w) => enqueue(w.job as JobName, { tenantId: w.tenantId } as never, { jobId: dispatchJobId(w.job, w.tenantId, QUARTER_HOUR_BUCKET_MS, now.getTime()) }),
    );
    result.enqueued = dispatched;
    result.failed = failed;
    if (result.truncated.length > 0) logger.warn('module quarter hour: workspaces past the bound were not enqueued', { component: 'jobs', modules: result.truncated });
    // Nothing got out at all: reporting success would claim a pass that did nothing.
    if (failed > 0 && dispatched === 0) throw new Error(`module-quarter-hour-dispatch: all ${failed} enqueues failed`);
    return result;
}
