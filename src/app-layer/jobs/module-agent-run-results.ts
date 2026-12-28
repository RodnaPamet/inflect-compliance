/**
 * `module-agent-run-results` — tell the modules how the agents' runs they asked
 * for ended (Islestone module 6.3c; U25).
 *
 * The work is `deliverModuleAgentRunResults` in
 * `usecases/module-agent-run-results.ts`: a bounded batch per run, oldest first,
 * each request claimed, its outcome read from the run, and the module's own
 * handler called, retried with back-off when it throws. A batch that does not
 * empty the queue is not a failure; the next sweep carries on. Platform's, not a
 * module's: it asks per row whether the workspace still holds the module.
 */
import { randomUUID } from 'node:crypto';

import { runJob } from '@/lib/observability/job-runner';
import { deliverModuleAgentRunResults, type ModuleAgentRunSweepResult } from '../usecases/module-agent-run-results';
import type { JobRunResult } from './types';

const COMPONENT = 'module-agent-run-results';

export async function runModuleAgentRunResultsJob(options?: {
    tenantId?: string;
    now?: Date;
}): Promise<{ result: JobRunResult; outcome: ModuleAgentRunSweepResult }> {
    return runJob(COMPONENT, async () => {
        const startedAt = new Date().toISOString();
        const startMs = performance.now();
        const outcome = await deliverModuleAgentRunResults({ now: options?.now, tenantId: options?.tenantId });
        const result: JobRunResult = {
            jobName: COMPONENT,
            jobRunId: randomUUID(),
            success: true,
            startedAt,
            completedAt: new Date().toISOString(),
            durationMs: Math.round(performance.now() - startMs),
            itemsScanned: outcome.due,
            itemsActioned: outcome.delivered,
            itemsSkipped: outcome.due - outcome.delivered,
            details: { retrying: outcome.retrying, closedUnheard: outcome.closedUnheard, deleted: outcome.deleted },
        };
        return { result, outcome };
    });
}
