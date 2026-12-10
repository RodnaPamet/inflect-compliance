/**
 * THE DEFERRAL STORE (Step 2f of `docs/claude-tool-runner-design.md`, #5530).
 *
 * The engine's reads and writes of `WorkflowRunDeferral`, as `run-store.ts`
 * and `step-recorder.ts` are for the run and its ledger, so no engine module
 * holds a Prisma call. The table has exactly two writers, this file and
 * `usecases/workflow-run-deferrals.ts` (the decision hook), and
 * `tests/guards/workflow-run-deferral-single-write-seam.test.ts` holds them.
 *
 * A deferral is a proposal the run waits on (kind `PROPOSAL`, Step 2f), or a
 * drawn flow's checkpoint the run stopped at (kind `CHECKPOINT`, canvas 5.1),
 * which no proposal decides: the run page's Resume approves it and Abort ends
 * the run. Its row moves one way (a trigger
 * holds it): WAITING while the proposal is undecided, DECIDED once a person
 * decides it in the queue, RESUMED when the run's next segment has sent its
 * first request from the transcript, or SETTLED when the run ended without
 * resuming. The transcript is cleared, and its hash kept, on RESUMED and
 * SETTLED (owner decision 3 of 2026-11-13).
 *
 * The transcript itself is read here as the string it was stored as, and
 * nothing in this file parses, sanitises or re-serialises it: its bytes are
 * what a thinking block's signature binds (`tool-runner/transcript.ts`).
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { appendAuditEntry } from '@/lib/audit';

import { clearCheckpointInTx } from './checkpoint-store';
import { recordStep } from './step-recorder';

/** The statuses in which a deferral still holds its run: it has not resumed or settled. */
export const OPEN_DEFERRAL_STATUSES = ['WAITING', 'DECIDED'] as const;

/** A decision a PERSON took in the proposal queue, the three a run resumes on. */
export const PERSON_DECISIONS = ['ACCEPTED', 'EDITED', 'REJECTED'] as const;
export type PersonDecision = (typeof PERSON_DECISIONS)[number];

export function isPersonDecision(value: string | null | undefined): value is PersonDecision {
    return (PERSON_DECISIONS as readonly string[]).includes(value ?? '');
}

/** The two things a run can wait on (canvas 5.1 added the second). */
export type DeferralKind = 'PROPOSAL' | 'CHECKPOINT';

/** How long a person has to decide a flow checkpoint (owner decision, 2026-12-10). */
export const FLOW_CHECKPOINT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** What a reader shows of one deferral: never its transcript. */
export interface DeferralView {
    readonly id: string;
    readonly runId: string;
    readonly stepSeq: number;
    readonly toolCalled: string;
    readonly kind: string;
    /** The proposal waited on; null for a CHECKPOINT. */
    readonly proposalId: string | null;
    /** The flow checkpoint stopped at; null for a PROPOSAL. */
    readonly checkpointKey: string | null;
    readonly status: string;
    readonly decision: string | null;
    readonly parkedAt: Date;
    readonly decidedAt: Date | null;
    readonly decidedByUserId: string | null;
    readonly resumedAt: Date | null;
    readonly settledAt: Date | null;
}

const VIEW_SELECT = {
    id: true,
    runId: true,
    stepSeq: true,
    toolCalled: true,
    kind: true,
    proposalId: true,
    checkpointKey: true,
    status: true,
    decision: true,
    parkedAt: true,
    decidedAt: true,
    decidedByUserId: true,
    resumedAt: true,
    settledAt: true,
} as const;

/**
 * The run's most recent deferral, whatever its status, for the run page; null
 * when the run never deferred. A run can defer more than once (it resumes and
 * defers again), and the latest is the one that holds it, if any does.
 */
export async function readLatestDeferral(ctx: RequestContext, runId: string): Promise<DeferralView | null> {
    return runInTenantContext(ctx, (db) =>
        db.workflowRunDeferral.findFirst({
            where: { tenantId: ctx.tenantId, runId },
            orderBy: { stepSeq: 'desc' },
            select: VIEW_SELECT,
        }),
    );
}

/**
 * The run's WAITING deferral, or null. One that waits on a PROPOSAL no generic
 * resume may continue; one stopped at a CHECKPOINT is continued by exactly that
 * resume (canvas 5.1).
 */
export async function readWaitingDeferral(ctx: RequestContext, runId: string): Promise<DeferralView | null> {
    return runInTenantContext(ctx, (db) =>
        db.workflowRunDeferral.findFirst({
            where: { tenantId: ctx.tenantId, runId, status: 'WAITING' },
            select: VIEW_SELECT,
        }),
    );
}

/**
 * Which of these runs wait on a proposal, and on which (the runs list offers
 * "Open proposal" in place of Resume). One bounded read for a page of runs.
 */
export async function readWaitingDeferralsForRuns(
    db: PrismaTx,
    ctx: RequestContext,
    runIds: readonly string[],
): Promise<Map<string, string>> {
    if (runIds.length === 0) return new Map();
    // A run stopped at a flow checkpoint is resumed like any parked run, so
    // only a PROPOSAL deferral replaces Resume.
    const rows = await db.workflowRunDeferral.findMany({
        where: { tenantId: ctx.tenantId, runId: { in: [...runIds] }, status: 'WAITING', kind: 'PROPOSAL' },
        select: { runId: true, proposalId: true },
        take: runIds.length,
    });
    return new Map(rows.flatMap((r) => (r.proposalId ? [[r.runId, r.proposalId] as const] : [])));
}

/**
 * Which of these proposals a run is WAITING on, and which run (the proposals
 * page marks them, so the reviewer knows the decision continues work).
 */
export async function readWaitingRunsForProposals(
    db: PrismaTx,
    ctx: RequestContext,
    proposalIds: readonly string[],
): Promise<Map<string, string>> {
    if (proposalIds.length === 0) return new Map();
    const rows = await db.workflowRunDeferral.findMany({
        where: { tenantId: ctx.tenantId, proposalId: { in: [...proposalIds] }, status: 'WAITING' },
        select: { runId: true, proposalId: true },
        take: proposalIds.length,
    });
    return new Map(rows.flatMap((r) => (r.proposalId ? [[r.proposalId, r.runId] as const] : [])));
}

/** A DECIDED deferral, as the resumed segment reads it: the transcript and the decision. */
export interface DecidedDeferral {
    readonly id: string;
    readonly stepSeq: number;
    readonly toolUseId: string;
    readonly toolCalled: string;
    readonly kind: DeferralKind;
    /** The proposal decided; null for a CHECKPOINT, which a person's resume decided. */
    readonly proposalId: string | null;
    readonly checkpointKey: string | null;
    readonly decision: PersonDecision;
    readonly transcriptJson: string;
    readonly transcriptHash: string;
    readonly model: string;
    readonly elapsedMsAtPark: number;
}

/**
 * The run's DECIDED deferral, or null when it has none: then the segment opens
 * as every segment does. A row whose decision is not a person's, or whose
 * transcript is gone, cannot be resumed from and reads as `UNREADABLE`, which
 * the engine settles rather than starting the conversation afresh.
 */
export async function readDecidedDeferral(
    ctx: RequestContext,
    runId: string,
): Promise<DecidedDeferral | 'UNREADABLE' | null> {
    const row = await runInTenantContext(ctx, (db) =>
        db.workflowRunDeferral.findFirst({
            where: { tenantId: ctx.tenantId, runId, status: 'DECIDED' },
            orderBy: { stepSeq: 'desc' },
            select: {
                id: true,
                stepSeq: true,
                toolUseId: true,
                toolCalled: true,
                kind: true,
                proposalId: true,
                checkpointKey: true,
                decision: true,
                transcriptJson: true,
                transcriptHash: true,
                model: true,
                elapsedMsAtPark: true,
            },
        }),
    );
    if (!row) return null;
    if (!isPersonDecision(row.decision) || row.transcriptJson === null) return 'UNREADABLE';
    // A CHECKPOINT is decided only by a resume, which records ACCEPTED, and a
    // PROPOSAL always names its proposal: any other row was not written here.
    if (row.kind === 'CHECKPOINT') {
        if (row.decision !== 'ACCEPTED' || row.checkpointKey === null) return 'UNREADABLE';
    } else if (row.kind !== 'PROPOSAL' || row.proposalId === null) {
        return 'UNREADABLE';
    }
    return { ...row, kind: row.kind, decision: row.decision, transcriptJson: row.transcriptJson };
}

/**
 * How many of the run's flow checkpoints a person has approved (canvas 5.1):
 * the run's segment. A checkpoint counts once it is DECIDED (approved, about to
 * resume) or RESUMED; one that expired or was aborted never did. Bounded by
 * the flow's own step cap, read as a count.
 */
export async function countApprovedCheckpoints(ctx: RequestContext, runId: string): Promise<number> {
    return runInTenantContext(ctx, (db) =>
        db.workflowRunDeferral.count({
            where: {
                tenantId: ctx.tenantId,
                runId,
                kind: 'CHECKPOINT',
                status: { in: ['DECIDED', 'RESUMED'] },
                decision: 'ACCEPTED',
            },
        }),
    );
}

/** The proposal a resumed segment reports to the model, read from the queue's own row. */
export async function readDeferredProposal(
    ctx: RequestContext,
    proposalId: string,
): Promise<{ kind: string; operation: string; status: string; createdEntityId: string | null } | null> {
    return runInTenantContext(ctx, (db) =>
        db.agentProposal.findFirst({
            where: { id: proposalId, tenantId: ctx.tenantId },
            select: { kind: true, operation: true, status: true, createdEntityId: true },
        }),
    );
}

/**
 * DECIDED → RESUMED, clearing the transcript, inside the transaction that
 * records the resumed segment's first step (`recordStep`'s `alsoInTx`). So
 * either the first request's step is in the ledger and the transcript is gone,
 * or neither: a retry never resends a conversation whose continuation was
 * already recorded. Conditional, so an abort that settled the row first keeps
 * its settlement; the step still lands and the abort stops the run at its
 * next check.
 */
export function markDeferralResumedInTx(ctx: RequestContext, deferralId: string): (db: PrismaTx) => Promise<void> {
    return async (db) => {
        await db.workflowRunDeferral.updateMany({
            where: { id: deferralId, tenantId: ctx.tenantId, status: 'DECIDED' },
            data: { status: 'RESUMED', resumedAt: new Date(), transcriptJson: null },
        });
    };
}

/**
 * Settle every OPEN deferral of a run that ended without resuming from it:
 * WAITING (nobody decided, or the run was aborted) settles `NOT_RESUMED`;
 * DECIDED keeps the person's decision, which stands on the proposal. Both
 * clear the transcript. Called in the abort's own transaction, and after any
 * settlement that is not a park. Returns how many rows it settled.
 */
export async function settleOpenDeferralsInTx(db: PrismaTx, ctx: RequestContext, runId: string): Promise<number> {
    const now = new Date();
    const waiting = await db.workflowRunDeferral.updateMany({
        where: { tenantId: ctx.tenantId, runId, status: 'WAITING' },
        data: { status: 'SETTLED', decision: 'NOT_RESUMED', settledAt: now, transcriptJson: null },
    });
    const decided = await db.workflowRunDeferral.updateMany({
        where: { tenantId: ctx.tenantId, runId, status: 'DECIDED' },
        data: { status: 'SETTLED', settledAt: now, transcriptJson: null },
    });
    return waiting.count + decided.count;
}

/** `settleOpenDeferralsInTx` in a transaction of its own. */
export async function settleOpenDeferrals(ctx: RequestContext, runId: string): Promise<number> {
    return runInTenantContext(ctx, (db) => settleOpenDeferralsInTx(db, ctx, runId));
}

// ─── The park (Step 2f, deploy 2) ───────────────────────────────────

/**
 * The proposals one propose call queued, by the step that made it: what a
 * deferred call waits on. Bounded to two, because a deferred call carries one
 * item, so a second row is itself the answer "not one".
 */
export async function readCallProposals(
    ctx: RequestContext,
    runId: string,
    stepSeq: number,
): Promise<Array<{ id: string; status: string; expiresAt: Date | null }>> {
    return runInTenantContext(ctx, (db) =>
        db.agentProposal.findMany({
            where: { tenantId: ctx.tenantId, runId, stepSeq },
            select: { id: true, status: true, expiresAt: true },
            orderBy: { createdAt: 'asc' },
            take: 2,
        }),
    );
}

/** What the run waits on: the proposal its deferred call queued, or the flow checkpoint it reached. */
export type ParkTarget =
    | { readonly kind: 'PROPOSAL'; readonly proposalId: string }
    | { readonly kind: 'CHECKPOINT'; readonly checkpointKey: string };

/** What parking writes, beside the checkpoint step. */
export interface ParkInput {
    readonly deferralId: string;
    readonly runId: string;
    /** The deferred (or `checkpoint`) call's TOOL_CALL seq. */
    readonly stepSeq: number;
    /** The HUMAN_CHECKPOINT's seq: the step after the run's last. */
    readonly checkpointSeq: number;
    readonly toolUseId: string;
    readonly toolCalled: string;
    readonly target: ParkTarget;
    readonly transcriptJson: string;
    readonly transcriptHash: string;
    readonly model: string;
    readonly elapsedMsAtPark: number;
    /** The wait's one clock: the proposal's own window, or a checkpoint's seven days. */
    readonly approvalExpiresAt: Date | null;
    readonly costTokens: number;
}

/** Raised inside the park's transaction when the run is no longer RUNNING, so nothing is written. */
class RunNoLongerRunning extends Error {
    constructor() {
        super('the run is no longer RUNNING');
    }
}

/**
 * PARK THE RUN, in ONE transaction ("2. The deferred call, and the parked
 * run"): the transcript is written; the HUMAN_CHECKPOINT step is recorded
 * PENDING, labelled `deferral` (or `flow-checkpoint`), naming the deferral,
 * the proposal or checkpoint, the tool and the call (never the transcript);
 * and the run moves RUNNING → AWAITING_APPROVAL CONDITIONALLY, with
 * `approvalExpiresAt` the wait's deadline. An operator's ABORTED stands: then
 * nothing is written and this returns `ABORTED`. `WORKFLOW_RUN_DEFERRED` is
 * audited after the commit, carrying the kind, the proposal id or checkpoint
 * key, the tool and the step seq only.
 */
export async function parkRun(ctx: RequestContext, input: ParkInput): Promise<'PARKED' | 'ABORTED'> {
    try {
        await recordStep(
            ctx,
            input.runId,
            input.checkpointSeq,
            'HUMAN_CHECKPOINT',
            {
                status: 'PENDING',
                label: input.target.kind === 'CHECKPOINT' ? 'flow-checkpoint' : 'deferral',
                input: {
                    deferralId: input.deferralId,
                    proposalId: input.target.kind === 'PROPOSAL' ? input.target.proposalId : null,
                    checkpointKey: input.target.kind === 'CHECKPOINT' ? input.target.checkpointKey : null,
                    toolCalled: input.toolCalled,
                    toolUseId: input.toolUseId,
                },
            },
            undefined,
            async (db) => {
                await db.workflowRunDeferral.create({
                    data: {
                        id: input.deferralId,
                        tenantId: ctx.tenantId,
                        runId: input.runId,
                        stepSeq: input.stepSeq,
                        toolUseId: input.toolUseId,
                        toolCalled: input.toolCalled,
                        kind: input.target.kind,
                        proposalId: input.target.kind === 'PROPOSAL' ? input.target.proposalId : null,
                        checkpointKey: input.target.kind === 'CHECKPOINT' ? input.target.checkpointKey : null,
                        transcriptJson: input.transcriptJson,
                        transcriptHash: input.transcriptHash,
                        model: input.model,
                        elapsedMsAtPark: input.elapsedMsAtPark,
                    },
                });
                const moved = await db.workflowRun.updateMany({
                    where: { id: input.runId, tenantId: ctx.tenantId, status: 'RUNNING' },
                    data: {
                        status: 'AWAITING_APPROVAL',
                        approvalExpiresAt: input.approvalExpiresAt,
                        stepCount: input.checkpointSeq + 1,
                        costTokens: input.costTokens,
                    },
                });
                if (moved.count === 0) throw new RunNoLongerRunning();
                // The deferral's transcript takes over from the continuation
                // checkpoint (#5854 item 3): one copy of the conversation while
                // the run waits, and the resumed segment checkpoints afresh.
                await clearCheckpointInTx(db, ctx.tenantId, input.runId);
            },
        );
    } catch (err) {
        if (err instanceof RunNoLongerRunning) return 'ABORTED';
        throw err;
    }
    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: ctx.apiKeyId ? 'API_KEY' : 'USER',
        entity: 'WorkflowRun',
        entityId: input.runId,
        action: 'WORKFLOW_RUN_DEFERRED',
        requestId: ctx.requestId,
        detailsJson: {
            category: 'access',
            kind: input.target.kind,
            proposalId: input.target.kind === 'PROPOSAL' ? input.target.proposalId : null,
            checkpointKey: input.target.kind === 'CHECKPOINT' ? input.target.checkpointKey : null,
            tool: input.toolCalled,
            stepSeq: input.stepSeq,
            deferralId: input.deferralId,
        },
    }).catch(() => undefined);
    return 'PARKED';
}
