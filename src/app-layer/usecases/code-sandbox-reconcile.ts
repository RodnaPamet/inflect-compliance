/**
 * THE CODE SANDBOX RECONCILIATION — agent code execution, Step 2
 * (`docs/agent-code-execution-design.md`, "Orphans are reaped").
 *
 * Run by the daily `data-lifecycle` job. It finds every code sandbox whose run
 * is no longer RUNNING, by its lease, and deletes it the way the run's own
 * session would have: by NAME, the deletion awaited, the lease closed only once
 * absence is confirmed, and `SANDBOX_DELETED` (reason `RECONCILED`) or
 * `SANDBOX_DELETE_FAILED` written on the run's ledger.
 *
 * WHICH SANDBOXES. A lease with the code owner (`agent-code-execution`), whose
 * run is not RUNNING, or no longer exists. A run that is parked or paused is
 * included on purpose: whatever continues it is a new segment, and a new
 * segment never reuses its sandbox. A RUNNING run's sandbox is never touched,
 * whoever holds the run: the session in that run deletes it at settle or park,
 * and a run nobody drives is reaped, after which the next pass takes it.
 *
 * NEVER A COLLECTOR SANDBOX. The read filters on the code owner, and every
 * write it makes (`closeCodeSandboxLease`) filters on it again; the CHECK
 * `OpenShellSandboxLease_code_sandbox_shape` makes a code lease the only kind
 * that names a run.
 *
 * BOUNDED AND METERED. One cross-tenant read of at most
 * `CODE_SANDBOX_RECONCILE_READ_CAP` leases, oldest first, one past it read so
 * truncation is a fact the pass holds (`READ_TRUNCATED`); every lease looked
 * at is counted by outcome on `agentic.code_execution.sandbox_reconcile`; the
 * deletes share one deadline. Never throws.
 *
 * NO GATEWAY IDENTITY, NO DELETE. Without a transport the pass deletes nothing
 * and counts `TRANSPORT_ABSENT`. It does not start a stopped gateway VM: a
 * delete that cannot reach it is `DELETE_FAILED` and stays for the next pass.
 *
 * @module app-layer/usecases/code-sandbox-reconcile
 */
import { buildSystemContext } from '@/app-layer/context-system';
import { CODE_SANDBOX_OWNER_JOB } from '@/lib/agentic/code-execution/sandbox-ledger';
import { deleteCodeSandbox, type CodeSandboxLedger } from '@/lib/agentic/code-execution/session';
import { codeSandboxStepRecord } from '@/lib/agentic/code-execution/sandbox-ledger';
import { recordStep } from '@/lib/agentic/drivers/step-recorder';
import type { SandboxTransport } from '@/lib/agentic/openshell/transport';
import { runInTenantContext, runWithoutRls } from '@/lib/db/rls-middleware';
import { recordCodeSandboxReconcile } from '@/lib/observability/integration-metrics';
import { logger } from '@/lib/observability/logger';

/** The job identity on every step and audit row the pass writes. */
export const CODE_SANDBOX_RECONCILE_SOURCE = 'code-sandbox-reconcile';

/**
 * Leases one pass reads. Capacity is 2 code sandboxes at once (design), so a
 * healthy deployment has at most a few orphans; 200 is room for a gateway that
 * was unreachable for weeks, and the oldest go first.
 */
export const CODE_SANDBOX_RECONCILE_READ_CAP = 200;

/** The whole pass's budget for gateway calls. */
export const CODE_SANDBOX_RECONCILE_DEADLINE_MS = 120_000;

export interface CodeSandboxReconcileTally {
    /** Code leases read. */
    readonly checked: number;
    /** Of those, left because their run is RUNNING. */
    readonly leftRunning: number;
    readonly deleted: number;
    readonly failed: number;
    /** Not attempted: no transport in this deploy, or the deadline passed. */
    readonly notAttempted: number;
    /** More leases existed than one pass reads. */
    readonly truncated: boolean;
}

export interface CodeSandboxReconcileOptions {
    /**
     * The deleter's transport, asked for only when there is something to
     * delete, so a pass with no orphan never touches the gateway's identity.
     * Absent, or answering null (no gateway identity in the deploy): nothing is
     * deleted.
     */
    readonly transport?: () => Promise<SandboxTransport | null>;
    readonly deadlineMs?: number;
}

export async function reconcileCodeSandboxes(options: CodeSandboxReconcileOptions = {}): Promise<CodeSandboxReconcileTally> {
    const empty: CodeSandboxReconcileTally = {
        checked: 0, leftRunning: 0, deleted: 0, failed: 0, notAttempted: 0, truncated: false,
    };
    try {
        return await reconcile(options);
    } catch (e) {
        logger.error('code sandbox reconciliation failed', {
            component: 'code-sandbox-reconcile',
            error: e instanceof Error ? e.message : String(e),
        });
        return empty;
    }
}

async function reconcile(options: CodeSandboxReconcileOptions): Promise<CodeSandboxReconcileTally> {
    const { leases, runs } = await runWithoutRls({ reason: 'cross-tenant-sweep' }, async (db) => {
        const leases = await db.openShellSandboxLease.findMany({
            where: { ownerJob: CODE_SANDBOX_OWNER_JOB },
            orderBy: { openedAt: 'asc' },
            take: CODE_SANDBOX_RECONCILE_READ_CAP + 1,
            select: { tenantId: true, runId: true, sandboxId: true, sandboxName: true },
        });
        const runIds = [...new Set(leases.map((l) => l.runId).filter((id): id is string => id !== null))];
        const runs = runIds.length === 0
            ? []
            : await db.workflowRun.findMany({
                where: { id: { in: runIds } },
                select: { id: true, tenantId: true, status: true },
                take: runIds.length,
            });
        return { leases, runs };
    });

    const truncated = leases.length > CODE_SANDBOX_RECONCILE_READ_CAP;
    if (truncated) recordCodeSandboxReconcile({ outcome: 'READ_TRUNCATED' });
    const read = leases.slice(0, CODE_SANDBOX_RECONCILE_READ_CAP);

    // A run counts only in its own tenant: a lease and a run of different
    // tenants is not the run's sandbox, and is treated as a run that is gone.
    const running = new Set(runs.filter((r) => r.status === 'RUNNING').map((r) => `${r.tenantId}:${r.id}`));
    const existing = new Set(runs.map((r) => `${r.tenantId}:${r.id}`));
    const stopped = read.filter((l) => l.runId === null || !running.has(`${l.tenantId}:${l.runId}`));
    const leftRunning = read.length - stopped.length;
    recordCodeSandboxReconcile({ outcome: 'LEFT_RUNNING' }, leftRunning);

    let deleted = 0;
    let failed = 0;
    let notAttempted = 0;
    const transport = stopped.length > 0 && options.transport ? await options.transport() : null;
    if (transport === null) {
        notAttempted = stopped.length;
        recordCodeSandboxReconcile({ outcome: 'TRANSPORT_ABSENT' }, notAttempted);
        if (notAttempted > 0) {
            logger.warn('code sandbox reconciliation: no gateway identity in this deploy; nothing deleted', {
                component: 'code-sandbox-reconcile',
                waiting: notAttempted,
            });
        }
        return { checked: read.length, leftRunning, deleted, failed, notAttempted, truncated };
    }

    const deadlineAt = Date.now() + (options.deadlineMs ?? CODE_SANDBOX_RECONCILE_DEADLINE_MS);
    for (const lease of stopped) {
        if (Date.now() >= deadlineAt) {
            notAttempted += 1;
            continue;
        }
        const ctx = buildSystemContext({
            tenantId: lease.tenantId,
            job: CODE_SANDBOX_RECONCILE_SOURCE,
            discriminator: lease.runId ?? lease.sandboxId,
        });
        const runId = lease.runId;
        // The step goes on the run's ledger when the run still exists; a run
        // that is gone has no ledger, and the audit of the lease is the log.
        const ledger: CodeSandboxLedger = runId !== null && existing.has(`${lease.tenantId}:${runId}`)
            ? { record: (lifecycle, facts) => recordAfterLastStep(ctx, runId, lifecycle, facts) }
            : { record: async () => undefined };
        // guardrail-allow: n+1 — reason: one gateway delete per orphaned sandbox, bounded by the read cap and the deadline.
        const ok = await deleteCodeSandbox({
            ctx,
            transport,
            ledger,
            sandbox: { sandboxId: lease.sandboxId, sandboxName: lease.sandboxName },
            reason: 'RECONCILED',
        });
        if (ok) deleted += 1;
        else failed += 1;
    }
    recordCodeSandboxReconcile({ outcome: 'DELETED' }, deleted);
    recordCodeSandboxReconcile({ outcome: 'DELETE_FAILED' }, failed);
    recordCodeSandboxReconcile({ outcome: 'NOT_ATTEMPTED' }, notAttempted);
    return { checked: read.length, leftRunning, deleted, failed, notAttempted, truncated };
}

/** A sandbox step on the run's ledger, after its last step, as the session writes it. */
async function recordAfterLastStep(
    ctx: ReturnType<typeof buildSystemContext>,
    runId: string,
    lifecycle: Parameters<CodeSandboxLedger['record']>[0],
    facts: Record<string, unknown>,
): Promise<void> {
    const last = await runInTenantContext(ctx, (db) =>
        db.workflowStep.findFirst({ where: { tenantId: ctx.tenantId, runId }, orderBy: { seq: 'desc' }, select: { seq: true } }),
    );
    await recordStep(ctx, runId, (last?.seq ?? 0) + 1, 'SYNTHESIS', codeSandboxStepRecord(lifecycle, facts));
}

/**
 * The deleter's transport for the daily pass, or null without a gateway
 * identity. Built with NO policy and NO template: it only deletes, and a
 * delete names a sandbox that already exists.
 */
export async function codeSandboxReconcileTransportFromEnv(): Promise<SandboxTransport | null> {
    const { gatewayTransportIsConfigured, GATEWAY_WORKSPACE } = await import(
        '@/app-layer/integrations/cloud-posture/sandboxed-collector-exec'
    );
    if (!gatewayTransportIsConfigured()) return null;
    const [{ grpcSandboxTransport }, { env }] = await Promise.all([
        import('@/lib/agentic/openshell/grpc-transport'),
        import('@/env'),
    ]);
    return grpcSandboxTransport({
        endpoint: env.SANDBOX_RUNTIME_GATEWAY_ENDPOINT as string,
        caCertPath: env.SANDBOX_RUNTIME_CA_CERT_PATH as string,
        clientCertPath: env.SANDBOX_RUNTIME_CLIENT_CERT_PATH as string,
        clientKeyPath: env.SANDBOX_RUNTIME_CLIENT_KEY_PATH as string,
        workspace: GATEWAY_WORKSPACE,
        policy: undefined,
    });
}
