/**
 * CODE SANDBOX CAPACITY (agent code execution, Step 3,
 * `docs/agent-code-execution-design.md`, "Capacity and the gateway").
 *
 * At most `CODE_SANDBOX_MAX_DEPLOYMENT` code sandboxes at once across the
 * deployment and `CODE_SANDBOX_MAX_PER_WORKSPACE` per workspace. A call over
 * either is REFUSED by name (`CODE_SANDBOX_CAPACITY`), never queued, as hosted
 * Managed Agents capacity is.
 *
 * The claim is taken BEFORE the gateway is started and the sandbox created,
 * which is why it cannot be a count of leases alone: a lease exists only once
 * the gateway has answered the create. So the SECURITY DEFINER function
 * `code_sandbox_claim_slot` counts, under one advisory lock and across every
 * tenant (RLS would hide the others from `app_user`), each run that holds a
 * slot: one with a live code lease, or one RUNNING with a claim younger than
 * `CODE_SANDBOX_CLAIM_WINDOW_SECONDS` (a sandbox being made). A sandbox whose
 * delete was never confirmed keeps its lease, and so keeps its slot, until the
 * reconciliation removes it: it is still occupying the gateway.
 *
 * The caller must hold the run (its lease token): a run executes code only on
 * the worker, which claims the run first. Refused rather than run uncounted.
 *
 * @module lib/agentic/code-execution/capacity
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db/rls-middleware';

/** Code sandboxes at once across the deployment (sized for the one e2-standard-2 gateway). */
export const CODE_SANDBOX_MAX_DEPLOYMENT = 2;
/** Code sandboxes at once in one workspace. */
export const CODE_SANDBOX_MAX_PER_WORKSPACE = 1;
/**
 * How long a claim with no lease yet holds its slot: the gateway's cold boot
 * (`START_WAIT_BUDGET_MS`, 120 s) plus the create, with room. A claim older
 * than this whose sandbox never appeared (a dead worker) stops counting by itself.
 */
export const CODE_SANDBOX_CLAIM_WINDOW_SECONDS = 180;

export type CodeSandboxCapacityOutcome =
    | { readonly ok: true }
    | { readonly ok: false; readonly reason: 'CODE_SANDBOX_CAPACITY'; readonly bound: 'WORKSPACE' | 'DEPLOYMENT' }
    | { readonly ok: false; readonly reason: 'RUN_NOT_HELD' };

/** Claim a code sandbox slot for the run. Writes nothing when it refuses. */
export async function claimCodeSandboxSlot(
    ctx: RequestContext,
    runId: string,
    caps: { readonly perWorkspace: number; readonly deployment: number } = {
        perWorkspace: CODE_SANDBOX_MAX_PER_WORKSPACE,
        deployment: CODE_SANDBOX_MAX_DEPLOYMENT,
    },
): Promise<CodeSandboxCapacityOutcome> {
    const lease = ctx.runLeaseToken;
    if (!lease) return { ok: false, reason: 'RUN_NOT_HELD' };
    const rows = await runInTenantContext(ctx, (db) =>
        db.$queryRaw<Array<{ outcome: string }>>`
            SELECT code_sandbox_claim_slot(
                ${ctx.tenantId}, ${runId}, ${lease},
                ${caps.perWorkspace}::int, ${caps.deployment}::int, ${CODE_SANDBOX_CLAIM_WINDOW_SECONDS}::int
            ) AS outcome`,
    );
    switch (rows[0]?.outcome) {
        case 'CLAIMED':
            return { ok: true };
        case 'TENANT_CAP':
            return { ok: false, reason: 'CODE_SANDBOX_CAPACITY', bound: 'WORKSPACE' };
        case 'DEPLOYMENT_CAP':
            return { ok: false, reason: 'CODE_SANDBOX_CAPACITY', bound: 'DEPLOYMENT' };
        default:
            return { ok: false, reason: 'RUN_NOT_HELD' };
    }
}

/**
 * Clear the run's pending claim, so a claim whose sandbox was never made, or
 * has gone, stops holding the slot before the window passes. Never throws: a
 * claim left behind stops counting at the window or when the run stops.
 */
export async function releaseCodeSandboxSlot(ctx: RequestContext, runId: string): Promise<void> {
    const lease = ctx.runLeaseToken;
    if (!lease) return;
    await runInTenantContext(ctx, (db) =>
        db.$executeRaw`SELECT code_sandbox_release_slot(${ctx.tenantId}, ${runId}, ${lease})`,
    ).catch(() => undefined);
}
