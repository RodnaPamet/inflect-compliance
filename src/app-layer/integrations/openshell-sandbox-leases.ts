/**
 * The lease that gives the kill switch something to enumerate — #4568.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE ROW IS THE LEASE
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * #4568 measured the gap: `grep -rn "sandboxId" prisma/schema.prisma` returned
 * nothing, so "delete the sandboxes of any agent that runs in one" enumerated
 * an EMPTY SET and the drill's sandbox arm reported
 * `not_exercised_unreachable`.
 *
 * Owner decision 2026-10-30: **execution-lifetime only.** A row exists exactly
 * while its sandbox does — opened when the gateway confirms a create, deleted
 * when a delete SETTLES. Nothing accumulates, which is the whole argument
 * against the alternative: a durable per-agent id would describe sandboxes that
 * no longer exist, and a kill switch that enumerates ghosts reports success
 * against nothing.
 *
 * So the guarantee is narrower than the issue's original wording and the
 * narrowing is the decision: a kill reaches the sandboxes of CURRENTLY-RUNNING
 * work. The other half of the coverage — a sandbox that outlives its execution
 * — is the leak the executor already logs at `error`, and now it is also a row
 * somebody can query.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WRITTEN FROM THE DECISION SEAM, NOT FROM THE EXECUTOR
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * 5.1 (#3971) already routes every lifecycle decision through one hook, and
 * #4563 made the posture scans pass one. That hook is the only place in this
 * product that observes a create and a delete, so it is where the lease is
 * maintained. The executor keeps its ownership property — it still never hands
 * the id out — and this module never touches a transport.
 *
 * @module app-layer/integrations/openshell-sandbox-leases
 */

import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { DELETION_IS_SETTLED } from '@/lib/agentic/openshell/transport';
import type { SandboxDecision } from '@/lib/agentic/openshell/sandbox-decisions';
import { CODE_SANDBOX_OWNER_JOB } from '@/lib/agentic/code-execution/sandbox-ledger';

export interface SandboxLease {
    /** What a RECORD names — this row, a decision row, an execution. */
    readonly sandboxId: string;
    /**
     * The gateway's CANONICAL NAME — what a delete call must send (#6207).
     *
     * `sandboxId` carried a comment saying it was "what a delete call takes".
     * Measured against the live 0.1.10 gateway: it is not. A get by NAME finds
     * the sandbox and a get by id does not, so a deleter wired to the id
     * no-ops, answers ALREADY_ABSENT and leaves the container running (#6204).
     */
    readonly sandboxName: string;
    /**
     * NULL only on a run's CODE sandbox, which attaches no credential provider
     * (agent code execution, Step 2; the CHECK
     * `OpenShellSandboxLease_code_sandbox_shape` holds it).
     */
    readonly providerName: string | null;
    readonly ownerJob: string;
    readonly openedAt: Date;
}

/** Open a lease. Idempotent on the sandbox id, which the gateway makes unique. */
/*
    EVERY FUNCTION TAKES THE TENANT-SCOPED `db`, never the global client.

    The table carries `FORCE ROW LEVEL SECURITY` with a `tenant_isolation`
    policy, so a write on the global client has no `app.tenant_id` set and the
    insert's `WITH CHECK` refuses it. That is the correct direction — a lease
    nobody's kill can reach is worse than no lease — and it is why the caller
    wraps these in `runInTenantContext` rather than reaching for `prisma`.
*/
export async function openSandboxLease(db: PrismaTx, input: {
    readonly tenantId: string;
    readonly sandboxId: string;
    /** The gateway's canonical name, for the sweep's delete — #6207. */
    readonly sandboxName: string;
    readonly providerName: string;
    readonly ownerJob: string;
}): Promise<void> {
    /*
        `upsert` rather than `create`, and the reason is not tidiness: a retried
        decision — the recorder is called from a hook the executor isolates, so
        a transient failure can be followed by a repeat — must not fail the
        second time and lose the lease for a sandbox that really exists. The
        unique index still means one row per sandbox.
    */
    await db.openShellSandboxLease.upsert({
        where: { sandboxId: input.sandboxId },
        create: {
            tenantId: input.tenantId,
            sandboxId: input.sandboxId,
            sandboxName: input.sandboxName,
            providerName: input.providerName,
            ownerJob: input.ownerJob,
        },
        update: {},
    });
}

/**
 * Close a lease, but ONLY when the deletion settled.
 *
 * `DELETION_OUTCOME_ACCEPTED` means admitted, not performed — the gateway's own
 * help text for it reads "Does not wait for" — and the proto3 zero carries no
 * assurance at all. Closing on either would delete the row for a sandbox that
 * is still running, which is exactly the ghost this design exists to avoid,
 * pointing the other way: the kill switch would stop seeing something real.
 */
export async function closeSandboxLease(db: PrismaTx, input: {
    readonly sandboxId: string;
    /** As the gateway spelled it. A `string`, because the decision carries one. */
    readonly outcome: string;
}): Promise<{ readonly closed: boolean }> {
    /*
        Membership in `DELETION_IS_SETTLED` is the single authority, tested on
        the STRING rather than on a cast. The decision also carries a `settled`
        boolean the executor computed, and trusting that instead would make two
        sources for one fact — a wrong one there would close the lease for a
        live sandbox, which is this design's failure in the dangerous direction.
    */
    const settled = (DELETION_IS_SETTLED as readonly string[]).includes(input.outcome);
    if (!settled) return { closed: false };
    // `deleteMany` rather than `delete`: a lease that is already gone is not an
    // error, and a throw here would surface as a recording failure.
    const res = await db.openShellSandboxLease.deleteMany({
        where: { sandboxId: input.sandboxId },
    });
    return { closed: res.count > 0 };
}

/** Every live sandbox of one tenant, oldest first so a leak is at the top. */
export async function listOpenSandboxLeases(db: PrismaTx, tenantId: string): Promise<SandboxLease[]> {
    const rows = await db.openShellSandboxLease.findMany({
        where: { tenantId },
        orderBy: { openedAt: 'asc' },
        select: {
            sandboxId: true,
            // Selected because the sweep deletes by it. A lease read without
            // it is a lease nobody can delete — #6207.
            sandboxName: true,
            providerName: true,
            ownerJob: true,
            openedAt: true,
        },
    });
    return rows;
}

/**
 * Maintain the lease for one decision.
 *
 * Returns what it did, so a caller can assert it rather than infer it. The
 * three kinds are handled explicitly and `execution-refused` maintains nothing
 * — a refusal that never created a sandbox has no lease to open, and one that
 * refused AFTER a create still has its own `sandbox-deleted` decision.
 */
export async function maintainSandboxLease(db: PrismaTx, input: {
    readonly tenantId: string;
    readonly ownerJob: string;
    /**
     * The gateway-side credential provider's NAME.
     *
     * Passed in rather than read off the decision, because `sandbox-created`
     * carries only the sandbox id — and an earlier draft of this function
     * filled the column with `ownerJob` instead, which defeats the column's
     * only purpose: chasing a leaked sandbox to what it could reach.
     */
    readonly providerName: string;
    readonly decision: SandboxDecision;
}): Promise<'opened' | 'closed' | 'unsettled' | 'not-applicable'> {
    const { decision } = input;
    if (decision.kind === 'sandbox-created') {
        await openSandboxLease(db, {
            tenantId: input.tenantId,
            sandboxId: decision.sandboxId,
            sandboxName: decision.sandboxName,
            providerName: input.providerName,
            ownerJob: input.ownerJob,
        });
        return 'opened';
    }
    if (decision.kind === 'sandbox-deleted') {
        const { closed } = await closeSandboxLease(db, {
            sandboxId: decision.sandboxId,
            outcome: decision.outcome,
        });
        return closed ? 'closed' : 'unsettled';
    }
    return 'not-applicable';
}

/**
 * What a kill actually reached, and what it could not — #4568's other half.
 *
 * The decision owes a coverage statement: "a row reading 'sandboxes deleted'
 * where the guarantee is 'sandboxes of running agents deleted' is the same
 * overclaim this phase keeps catching elsewhere." So this returns the counts
 * and the reason, and the caller writes them verbatim.
 *
 * ═══ WHY IT NEVER THROWS ═══
 *
 * The kill switch is the safety control; deleting a sandbox is cleanup after
 * it. A kill that failed because a gateway was unreachable would be the control
 * failing for a reason outside its own job — so every failure here becomes a
 * COUNT and a reason, and the kill proceeds either way.
 *
 * ═══ WHY `transport-absent` IS NOT A PASS ═══
 *
 * With no transport configured (a deploy with no gateway identity, or
 * `KILL_DELETES_SANDBOXES_ACTIVE` set back to false) this enumerates the leases
 * and deletes nothing. That is recorded as `transport-absent` with the number
 * it would have reached, which is the honest reading and the one an auditor
 * needs. Reporting `0 sandboxes deleted` with no qualifier would read as "there
 * were none".
 */
export interface SandboxSweep {
    readonly attempted: number;
    readonly deleted: number;
    readonly failed: number;
    /** Why the sweep covered what it did. Never a bare count. */
    readonly coverage:
        | 'running-work-only'
        | 'transport-absent'
        /*
            An AGENT kill reached that agent's CODE sandboxes and nothing else
            (agent code execution, Step 6). A collector's lease names no agent,
            so an agent kill still cannot reach one, and this value says so
            rather than reading as "every sandbox of the agent".
        */
        | 'agent-code-sandboxes-only'
        /*
            Kept for the audit rows written before Step 6, which said an AGENT
            kill had no subjects at all. Nothing writes it now.
        */
        | 'agent-scoped-no-subjects';
}

/**
 * The live CODE sandboxes of one agent: a code lease names its run, and the
 * run names its agent. Two reads rather than a join, because the lease's
 * `runId` is deliberately not a foreign key (a cascade from the run would drop
 * the lease of a sandbox that still exists). At most a handful of rows: the
 * capacity claim holds two code sandboxes for the whole deployment.
 */
async function listOpenCodeSandboxLeasesOfAgent(db: PrismaTx, tenantId: string, agentId: string): Promise<SandboxLease[]> {
    const leases = await db.openShellSandboxLease.findMany({
        where: { tenantId, ownerJob: CODE_SANDBOX_OWNER_JOB, runId: { not: null } },
        orderBy: { openedAt: 'asc' },
        select: { sandboxId: true, sandboxName: true, providerName: true, ownerJob: true, openedAt: true, runId: true },
    });
    if (leases.length === 0) return [];
    const runs = await db.workflowRun.findMany({
        where: { tenantId, agentId, id: { in: leases.map((l) => l.runId as string) } },
        select: { id: true },
    });
    const ofAgent = new Set(runs.map((r) => r.id));
    return leases
        .filter((l) => ofAgent.has(l.runId as string))
        .map(({ sandboxId, sandboxName, providerName, ownerJob, openedAt }) => ({
            sandboxId,
            sandboxName,
            providerName,
            ownerJob,
            openedAt,
        }));
}

/*
    THE SWEEP RUNS OUTSIDE ANY TRANSACTION, and takes a context rather than a
    client so it cannot be handed one (agent code execution, Step 6).

    A delete is a gateway call followed by up to `SANDBOX_DELETION_WAIT_MS`
    (30 s) of waiting for absence. Run inside the kill's own transaction, whose
    Prisma timeout is 5 s, a slow gateway expired the transaction and ROLLED THE
    KILL BACK: the stop control lost to its own cleanup. That was invisible
    while `KILL_DELETES_SANDBOXES_ACTIVE` was false, because nothing was ever
    deleted. So the leases are read in a short transaction of their own, and
    each delete happens after it has committed.
*/
export async function sweepOpenSandboxLeases(ctx: RequestContext, input: {
    readonly tenantId: string;
    /** Null for a TENANT or PLATFORM kill; an id narrows it. */
    readonly agentId: string | null;
    /** Absent on a deploy with no gateway identity. Without one, nothing is deleted. */
    readonly deleteSandbox?: (sandboxName: string) => Promise<void>;
}): Promise<SandboxSweep> {
    /*
        AN AGENT KILL REACHES THAT AGENT'S CODE SANDBOXES, and only those
        (agent code execution, Step 6). A code lease names its run and the run
        names its agent, which is an attribution this schema keeps. A
        collector's lease names a posture collection, not an agent, so an
        agent kill still cannot reach one; the coverage says so rather than
        reading as "every sandbox of the agent". Before Step 6 an agent kill
        reached nothing (`agent-scoped-no-subjects`), and a code run's sandbox
        would have outlived the kill of the agent running it. A TENANT or
        PLATFORM kill reaches every live sandbox of the tenant.
    */
    const agentScoped = input.agentId !== null;
    const leases = await runInTenantContext(ctx, (db) =>
        agentScoped
            ? listOpenCodeSandboxLeasesOfAgent(db, input.tenantId, input.agentId as string)
            : listOpenSandboxLeases(db, input.tenantId),
    );
    if (input.deleteSandbox === undefined) {
        return {
            attempted: leases.length,
            deleted: 0,
            failed: 0,
            coverage: 'transport-absent',
        };
    }

    let deleted = 0;
    let failed = 0;
    for (const lease of leases) {
        try {
            // THE NAME. Addressed by id this deletes nothing, answers
            // ALREADY_ABSENT and leaves the container running — #6204/#6207.
            await input.deleteSandbox(lease.sandboxName);
            // The LEASE is closed by the delete's own decision, through the
            // same hook that opened it — not from here. Two writers for one row
            // is how a lease gets closed for a sandbox that is still running.
            deleted += 1;
        } catch {
            // Counted, never rethrown. See the note above: the kill is the
            // control, this is cleanup after it.
            failed += 1;
        }
    }
    return {
        attempted: leases.length,
        deleted,
        failed,
        coverage: agentScoped ? 'agent-code-sandboxes-only' : 'running-work-only',
    };
}

/*
    ═══════════════════════════════════════════════════════════════════════
    A RUN'S CODE SANDBOX — agent code execution, Step 2
    ═══════════════════════════════════════════════════════════════════════

    The same row, the same rule (it lives exactly as long as the sandbox), with
    two differences the CHECK `OpenShellSandboxLease_code_sandbox_shape` holds:
    the owner is `CODE_SANDBOX_OWNER_JOB` and the lease names its RUN, and it
    names NO provider, because model-written code holds no credential.

    Written here rather than in the session so that this module stays the one
    that writes the table. The session (`lib/agentic/code-execution/session.ts`)
    is the only caller of the three functions below that change a row, and the
    reconciliation (`usecases/code-sandbox-reconcile.ts`) the only other.
*/

/** A run's code sandbox, as its lease records it. */
export interface CodeSandboxLease {
    readonly sandboxId: string;
    readonly sandboxName: string;
    readonly openedAt: Date;
}

/**
 * Open the lease of a run's code sandbox, once the gateway confirmed the create.
 *
 * A plain `create`, not the collector's `upsert`: the lease is unique on the
 * run, and a second live code sandbox for one run is exactly what that unique
 * refuses. The session reads (and deletes) an earlier segment's sandbox before
 * it creates one, so a conflict here is a bug, and it surfaces as one.
 */
export async function openCodeSandboxLease(db: PrismaTx, input: {
    readonly tenantId: string;
    readonly runId: string;
    readonly sandboxId: string;
    readonly sandboxName: string;
}): Promise<void> {
    await db.openShellSandboxLease.create({
        data: {
            tenantId: input.tenantId,
            runId: input.runId,
            sandboxId: input.sandboxId,
            sandboxName: input.sandboxName,
            providerName: null,
            ownerJob: CODE_SANDBOX_OWNER_JOB,
        },
    });
}

/** The run's live code sandbox, or null. One at most: the lease is unique on the run. */
export async function readCodeSandboxLease(db: PrismaTx, runId: string): Promise<CodeSandboxLease | null> {
    return db.openShellSandboxLease.findFirst({
        where: { runId, ownerJob: CODE_SANDBOX_OWNER_JOB },
        select: { sandboxId: true, sandboxName: true, openedAt: true },
    });
}

/**
 * Close a code sandbox's lease, once its ABSENCE is confirmed.
 *
 * The caller decides "confirmed" (a settled outcome, or `awaitDeleted`
 * resolved after an ACCEPTED or a zero), and calls this only then. Keyed on the
 * sandbox id and the code owner, so it can never close a collector's lease.
 */
export async function closeCodeSandboxLease(db: PrismaTx, input: { readonly sandboxId: string }): Promise<{ readonly closed: boolean }> {
    const res = await db.openShellSandboxLease.deleteMany({
        where: { sandboxId: input.sandboxId, ownerJob: CODE_SANDBOX_OWNER_JOB },
    });
    return { closed: res.count > 0 };
}
