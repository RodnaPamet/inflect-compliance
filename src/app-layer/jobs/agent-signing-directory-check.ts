/**
 * agent-signing-directory-check — read every recorded signing key directory once
 * a day (docs/ai-architecture/mastercard-agent-pay.md 2.4). `schedules.ts`
 * states the minute and why.
 *
 * It visits every live workspace with a directory recorded for an agent that is
 * not retired. A payload naming a `tenantId` narrows that to one workspace and
 * widens nothing: a deleted workspace's directory is not read either way.
 *
 * @module app-layer/jobs/agent-signing-directory-check
 */
import type { AgentSigningDirectoryCheckPayload, JobRunResult } from './types';
import { runJob } from '@/lib/observability/job-runner';
import { logger } from '@/lib/observability/logger';
import { prisma } from '@/lib/prisma';
import { recordSigningDirectoryCheck } from '@/lib/observability/integration-metrics';
import { drainPages, DRAIN_PAGE_SIZE } from './drain-pages';
import {
    createDirectoryReads,
    runSigningDirectoryCheck,
    type SigningDirectoryCheckResult,
} from '../usecases/agent-signing-directory-check';

/** The workspaces the sweep checks. Drained, never capped. */
async function discoverTenants(tenantId: string | undefined): Promise<string[]> {
    const rows = await drainPages((cursor) =>
        prisma.agentSigningDirectory.findMany({
            where: {
                tenant: { deletedAt: null },
                agent: { status: { not: 'RETIRED' }, deletedAt: null },
                ...(tenantId ? { tenantId } : {}),
            },
            select: { id: true, tenantId: true },
            orderBy: { id: 'asc' },
            take: DRAIN_PAGE_SIZE,
            ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        }),
    );
    return [...new Set(rows.map((r) => r.tenantId))].sort();
}

export async function runSigningDirectoryCheckSweep(
    payload: AgentSigningDirectoryCheckPayload,
    jobRunId: string,
    now?: Date,
): Promise<SigningDirectoryCheckResult[]> {
    const tenantIds = await discoverTenants(payload.tenantId);
    if (tenantIds.length === 0) {
        // Ordinary while nobody has recorded one, so not a warning.
        logger.info('agentic: no signing key directory is recorded, so none was read', {
            component: 'agent-signing-directory-check',
            explicitTenant: payload.tenantId ?? null,
        });
        recordSigningDirectoryCheck({ outcome: 'swept_nobody', byOutcome: {} });
        return [];
    }
    const reads = createDirectoryReads(() => now ?? new Date());
    const results: SigningDirectoryCheckResult[] = [];
    for (const tenantId of tenantIds) {
        results.push(await runSigningDirectoryCheck({ tenantId, jobRunId, reads, ...(now ? { now } : {}) }));
    }
    return results;
}

/** BullMQ executor body. */
export async function runSigningDirectoryCheckJob(payload: AgentSigningDirectoryCheckPayload): Promise<JobRunResult> {
    return runJob(
        'agent-signing-directory-check',
        async () => {
            const jobRunId = crypto.randomUUID();
            const startedAt = new Date().toISOString();
            const startMs = performance.now();
            const results = await runSigningDirectoryCheckSweep(payload, jobRunId);
            const errored = results.filter((x) => x.status === 'ERROR').length;
            const sum = (pick: (x: SigningDirectoryCheckResult) => number) => results.reduce((n, x) => n + pick(x), 0);
            return {
                jobName: 'agent-signing-directory-check',
                jobRunId,
                success: errored === 0,
                // Not retried: each failed workspace's ERROR row is written, and
                // tomorrow's tick is the retry.
                ...(errored > 0 ? { errorMessage: `${errored} tenant pass(es) recorded ERROR`, noRetry: true } : {}),
                startedAt,
                completedAt: new Date().toISOString(),
                durationMs: Math.round(performance.now() - startMs),
                itemsScanned: sum((x) => x.checked + x.superseded + x.failed),
                itemsActioned: sum((x) => x.opened + x.reopened + x.closed),
                itemsSkipped: sum((x) => x.superseded + x.failed),
                details: {
                    tenants: results.length,
                    checked: sum((x) => x.checked),
                    valid: sum((x) => x.byOutcome.VALID ?? 0),
                    opened: sum((x) => x.opened),
                    reopened: sum((x) => x.reopened),
                    closed: sum((x) => x.closed),
                    superseded: sum((x) => x.superseded),
                    failed: sum((x) => x.failed),
                    errored,
                },
            };
        },
        { tenantId: payload.tenantId },
    );
}
