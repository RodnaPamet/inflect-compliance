/**
 * WHAT A READER SHOWS OF A DEFERRED CALL (Step 2f of
 * `docs/claude-tool-runner-design.md`, "6. The ledger, Art 12 and the UI",
 * #5530): the run page's view of its deferral, and which proposals on the
 * queue page a run is waiting on. Reads only, never the transcript.
 *
 * Apart from the decision hook (`workflow-run-deferrals.ts`) so a page that
 * only reads loads none of the hook's queue and audit machinery.
 */
import type { RequestContext } from '../types';
import { assertCanRead } from '@/app-layer/policies/common';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { readLatestDeferral, readWaitingRunsForProposals } from '@/lib/agentic/drivers/deferral-store';

/** A run's deferral as the run page shows it: never the transcript. */
export interface RunDeferralView {
    /**
     * `PROPOSAL` (a deferred tool call: the queue decides it) or `CHECKPOINT`
     * (a drawn flow's checkpoint, canvas 5.1: the page's Resume approves it and
     * Abort ends the run).
     */
    readonly kind: string;
    readonly status: string;
    readonly decision: string | null;
    /** The proposal waited on; null for a CHECKPOINT. */
    readonly proposalId: string | null;
    /** The proposal's kind, or null when the proposal cannot be read. */
    readonly proposalKind: string | null;
    readonly toolCalled: string;
    /** The seq of the deferred call's TOOL_CALL step; its checkpoint follows it. */
    readonly stepSeq: number;
    readonly parkedAt: string;
    /** The wait's one clock: the proposal's own window, or the run's checkpoint window. */
    readonly deadline: string | null;
    readonly decidedAt: string | null;
    /**
     * Who decided, by display name, or null when they are not a member of this
     * workspace (#5764). Never the raw user id: the page shows this to a reader.
     */
    readonly decidedBy: string | null;
}

/**
 * The run's latest deferral, for the run page (Step 2f): a parked run shows
 * as waiting for a decision, with the proposal's kind, its deadline and a link
 * to it; a decided one names who decided (by name) and when. Null for a run that never
 * deferred. Read under the run page's own gate, as the run is.
 */
export async function readRunDeferralView(ctx: RequestContext, runId: string): Promise<RunDeferralView | null> {
    assertCanRead(ctx);
    const deferral = await readLatestDeferral(ctx, runId);
    if (!deferral) return null;
    const decidedByUserId = deferral.decidedByUserId;
    const proposalId = deferral.proposalId;
    const [proposal, run, decider] = await runInTenantContext(ctx, (db) =>
        Promise.all([
            proposalId
                ? db.agentProposal.findFirst({
                      where: { id: proposalId, tenantId: ctx.tenantId },
                      select: { kind: true, expiresAt: true },
                  })
                : null,
            // A checkpoint's clock is the run's own `approvalExpiresAt`.
            deferral.kind === 'CHECKPOINT'
                ? db.workflowRun.findFirst({
                      where: { id: runId, tenantId: ctx.tenantId },
                      select: { approvalExpiresAt: true },
                  })
                : null,
            // The decider's name, as the run's starter is named
            // (`readWorkflowRunProvenance`): only a member of THIS workspace.
            decidedByUserId
                ? db.tenantMembership.findFirst({
                      where: { tenantId: ctx.tenantId, userId: decidedByUserId },
                      select: { user: { select: { name: true, email: true } } },
                  })
                : null,
        ]),
    );
    const deadline = deferral.kind === 'CHECKPOINT' ? run?.approvalExpiresAt : proposal?.expiresAt;
    return {
        kind: deferral.kind,
        status: deferral.status,
        decision: deferral.decision,
        proposalId,
        proposalKind: proposal?.kind ?? null,
        toolCalled: deferral.toolCalled,
        stepSeq: deferral.stepSeq,
        parkedAt: deferral.parkedAt.toISOString(),
        deadline: deadline ? deadline.toISOString() : null,
        decidedAt: deferral.decidedAt ? deferral.decidedAt.toISOString() : null,
        decidedBy: decider?.user ? decider.user.name || decider.user.email : null,
    };
}

/**
 * Which of these proposals a run is WAITING on, for the proposals page: the
 * reviewer is told the decision continues work. One bounded read.
 */
export async function readProposalsRunsWaitOn(
    ctx: RequestContext,
    proposalIds: readonly string[],
): Promise<ReadonlySet<string>> {
    assertCanRead(ctx);
    const waiting = await runInTenantContext(ctx, (db) => readWaitingRunsForProposals(db, ctx, proposalIds));
    return new Set(waiting.keys());
}
