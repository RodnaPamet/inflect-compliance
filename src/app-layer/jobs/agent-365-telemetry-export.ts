/**
 * `agent-365-telemetry-export` — send queued agent runs to Microsoft Agent 365
 * observability (#6338, Step 3b of docs/microsoft-agent-365-integration-design.md).
 *
 * The work is `exportDueAgent365Telemetry` in
 * `usecases/agent-365-telemetry-export.ts`: a bounded batch per run, oldest
 * first, each export claimed, re-checked against the owner's opt-in and the
 * agent identity, built from stored rows, sent with the identity's own token
 * and settled from Microsoft's per-sink answer. A batch that does not empty the
 * outbox is not a failure; the next sweep carries on.
 */
import { randomUUID } from 'node:crypto';

import { runJob } from '@/lib/observability/job-runner';
import { exportDueAgent365Telemetry, type Agent365ExportSweepResult } from '../usecases/agent-365-telemetry-export';
import type { JobRunResult } from './types';

const COMPONENT = 'agent-365-telemetry-export';

export async function runAgent365TelemetryExportJob(options?: {
    tenantId?: string;
    now?: Date;
}): Promise<{ result: JobRunResult; outcome: Agent365ExportSweepResult }> {
    return runJob(COMPONENT, async () => {
        const startedAt = new Date().toISOString();
        const startMs = performance.now();
        const outcome = await exportDueAgent365Telemetry({ now: options?.now, tenantId: options?.tenantId });
        const result: JobRunResult = {
            jobName: COMPONENT,
            jobRunId: randomUUID(),
            success: true,
            startedAt,
            completedAt: new Date().toISOString(),
            durationMs: Math.round(performance.now() - startMs),
            itemsScanned: outcome.due,
            itemsActioned: outcome.sent,
            itemsSkipped: outcome.retrying + outcome.settledOther,
        };
        return { result, outcome };
    });
}
