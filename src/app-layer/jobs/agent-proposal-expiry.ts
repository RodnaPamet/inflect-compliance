/**
 * EXPIRE STALE AGENT PROPOSALS — the sweep that bounds the review queue.
 *
 * OWASP ASI09. Queue depth is itself a driver of rubber-stamping, so an
 * unbounded review queue is part of the threat model rather than a housekeeping
 * matter. `src/lib/agentic/proposal-expiry.ts` owns the window arithmetic and
 * the reasoning; this is the nightly pass that acts on it.
 *
 * ── This job is BOOKKEEPING, not enforcement ─────────────────────────
 *
 * The refusal lives in `approveAgentProposal`, which reads the CLOCK rather
 * than the status. That ordering matters: this pass runs once a day, so there
 * is always a window of up to a day between a deadline passing and this job
 * noticing, and if the usecase trusted the status a proposal could be approved
 * throughout it. The deadline would then be enforced by a cron's punctuality
 * instead of by the deadline. So a dead worker here degrades the queue's
 * TIDINESS, never its safety.
 *
 * ── Nothing is deleted ───────────────────────────────────────────────
 *
 * An expired proposal is the record of something an agent asked for and no
 * human ever agreed to. That is evidence: it is the raw material for "what is
 * this agent trying to do that nobody wants?", and it is the only trace that
 * the queue was too long to serve. So the pass is a status transition to a
 * terminal `EXPIRED` plus one hash-chained audit row. The payload, the
 * rationale, the guard verdict, the agent attribution and the pinned policy-card
 * version are all left exactly as they were, and `reviewedByUserId` stays NULL
 * because nobody reviewed it — writing a reviewer here would be inventing the
 * decision the whole subsystem exists to record honestly.
 *
 * ── The backfill, and why it grants time rather than taking it ───────
 *
 * `expiresAt` was added to a populated table without a backfill (SQL cannot
 * resolve a proposal's approval rung), so every pre-existing PENDING row has
 * NULL. NULL means NO DEADLINE RECORDED, not "expired" — `isProposalExpired`
 * returns false for it, deliberately.
 *
 * This pass stamps those rows with a deadline a FULL WINDOW FROM NOW rather
 * than from their `createdAt`. Computing it from `createdAt` would retire every
 * proposal older than a week on the first run after deploy — a mass expiry
 * nobody scheduled, which is an outage wearing the costume of a control. The
 * grace is one-time by construction: once stamped, the row is on the ordinary
 * clock like every other.
 */
import type { PrismaClient } from '@prisma/client';

import { appendAuditEntry } from '@/lib/audit';
import { logger } from '@/lib/observability/logger';
import { UNCARDED_PROPOSAL_WINDOW_DAYS } from '@/lib/agentic/proposal-expiry';
import { recordRunsDecisionsUnreviewed } from '@/app-layer/ai/decision-log';
import { buildSystemContext } from '@/app-layer/context-system';
import { settleDeferralForProposal, settleExpiredCheckpoint } from '@/app-layer/usecases/workflow-run-deferrals';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * How many proposals one pass will expire.
 *
 * A bound rather than "all of them" because each expiry writes a hash-chained
 * audit row, and the chain serialises on an advisory lock — an unbounded first
 * run over a large backlog would hold that lock for as long as it took. What is
 * left over is expired by tomorrow's pass; the usecase already refuses to
 * approve any of them in the meantime, so the lag costs tidiness and nothing
 * else.
 */
export const EXPIRY_BATCH_LIMIT = 500;

/**
 * How long after it was made a proposal may stand claimed for an agent's own
 * write (Islestone module 6.3e) without naming what it made. The write follows
 * the proposal in the same call, so one this old belongs to a process that died.
 */
const AUTOMATIC_UNFINISHED_MS = 15 * 60 * 1000;

export interface AgentProposalExpiryOptions {
    /** Scope to one tenant. Omitted = system-wide, which is how it is scheduled. */
    tenantId?: string;
    /** Override the "now" anchor — test-only seam, mirroring the other sweeps. */
    now?: Date;
}

export interface AgentProposalExpiryResult {
    /** PENDING rows whose window had closed when this pass looked. */
    scanned: number;
    /** Rows this pass moved PENDING -> EXPIRED. */
    expired: number;
    /** Pre-existing rows this pass gave a deadline to for the first time. */
    backfilled: number;
    /** Claims for an agent's own write that never named what they made, given back to a person (6.3e). */
    handedBack: number;
    /**
     * Rows that were due but lost the conditional claim — somebody approved or
     * rejected them between the read and the write. Reported rather than
     * swallowed: a non-zero value here is the measurable footprint of the race
     * the claim predicate exists to lose safely.
     */
    raced: number;
    /** Decision-log rows stamped "no human review" for runs whose last proposal expired (#4896). */
    runsSettled: number;
    /**
     * Runs PARKED on a deferred call whose proposal this pass expired, settled
     * FAILED (Step 2f, owner decision 4a), plus deferrals left WAITING behind a
     * proposal already decided, handed to the decision hook again (the heal).
     */
    deferralsSettled: number;
}

export async function runAgentProposalExpiry(
    db: PrismaClient,
    options: AgentProposalExpiryOptions = {},
): Promise<AgentProposalExpiryResult> {
    const now = options.now ?? new Date();
    const { tenantId } = options;
    const tenantScope = tenantId ? { tenantId } : {};

    logger.info('agent-proposal expiry sweep starting', {
        component: 'agent-proposal-expiry',
        scope: tenantId ? 'tenant-scoped' : 'system-wide',
        // NAMED at the sink, never spread. `local/no-raw-prompt-logging`
        // cannot read the keys of a spread object, so a conditional spread
        // here is a field bag this repo's own census counts as a hole — and
        // the hole is the shape a prompt would hide in.
        tenantId: tenantId ?? null,
    });

    // ── 0. What an agent was making by itself when its process died waits for a
    // person again (6.3e). Whoever approves it makes nothing twice: the module
    // knows the proposal by its id. One whose window has closed goes on below.
    const { count: handedBack } = await db.agentProposal.updateMany({
        where: { ...tenantScope, status: 'AUTOMATIC', createdEntityId: null, createdAt: { lt: new Date(now.getTime() - AUTOMATIC_UNFINISHED_MS) } },
        data: { status: 'PENDING', automaticForUserId: null },
    });

    // ── 1. Backfill. One statement, no loop, no per-row decision. ──
    const backfill = await db.agentProposal.updateMany({
        where: { ...tenantScope, status: 'PENDING', expiresAt: null },
        data: { expiresAt: new Date(now.getTime() + UNCARDED_PROPOSAL_WINDOW_DAYS * MS_PER_DAY) },
    });

    // ── 2. The due rows. ONE read; the loop below writes only. ──
    const due = await db.agentProposal.findMany({
        where: { ...tenantScope, status: 'PENDING', expiresAt: { lte: now } },
        select: { id: true, tenantId: true, kind: true, agentId: true, expiresAt: true, runId: true },
        orderBy: { expiresAt: 'asc' },
        take: EXPIRY_BATCH_LIMIT,
    });

    let expired = 0;
    let raced = 0;
    /** The runs whose proposals expired here, for the decision log (#4896). */
    const expiredFromRuns: { tenantId: string; runId: string; proposalId: string }[] = [];

    for (const proposal of due) {
        // Conditional claim, exactly as `approveAgentProposal` does it: the
        // database decides. A reviewer who approved this row a millisecond ago
        // holds it, and this pass must not overwrite their decision with
        // EXPIRED — which is the direction that would destroy evidence.
        const claim = await db.agentProposal.updateMany({
            where: { id: proposal.id, tenantId: proposal.tenantId, status: 'PENDING' },
            data: { status: 'EXPIRED' },
        });
        if (claim.count === 0) {
            raced += 1;
            continue;
        }
        expired += 1;
        if (proposal.runId) {
            expiredFromRuns.push({ tenantId: proposal.tenantId, runId: proposal.runId, proposalId: proposal.id });
        }

        await appendAuditEntry({
            tenantId: proposal.tenantId,
            // `userId: null`: nobody did this, which is the whole fact the row
            // records. An actor invented here would read, forever, as a person
            // who made a decision.
            userId: null,
            actorType: 'SYSTEM',
            entity: 'AgentProposal',
            entityId: proposal.id,
            action: 'AGENT_PROPOSAL_EXPIRED',
            detailsJson: {
                category: 'access',
                kind: proposal.kind,
                agentId: proposal.agentId,
                expiredAt: proposal.expiresAt ? proposal.expiresAt.toISOString() : null,
            },
            metadataJson: { agentId: proposal.agentId, reason: 'review_window_closed' },
        }).catch(() => undefined);
    }

    // ── 3a. The runs PARKED on those proposals (Step 2f). ──
    // Nobody decided, so a run that waited on one does not continue: it settles
    // FAILED with a named reason and its transcript is cleared (owner decision
    // 4a). Before step 3, so a run settled here is a finished run there. Then
    // the HEAL: a deferral still WAITING behind a proposal somebody already
    // decided (the hook failed after the decision committed) is handed to the
    // hook again, which resumes it under the decider the queue recorded.
    let deferralsSettled = 0;
    for (const p of expiredFromRuns) {
        const outcome = await settleDeferralForProposal(
            buildSystemContext({ tenantId: p.tenantId, job: 'agent-proposal-expiry', discriminator: p.proposalId }),
            p.proposalId,
        );
        if (outcome === 'SETTLED_EXPIRED') deferralsSettled += 1;
    }
    deferralsSettled += await healDecidedDeferrals(db, tenantScope);
    // ── 3b. Flow checkpoints nobody approved in seven days (canvas 5.1). ──
    deferralsSettled += await expireFlowCheckpoints(db, tenantScope, now);

    // ── 3. The runs those proposals came from (#4896). ──
    // A finished run whose last pending proposal expired undecided was never
    // reviewed, so its model calls are stamped "no human review" rather than
    // left "awaiting review" for ever. Best-effort: the expiries are written.
    const runsSettled = await settleExpiredProposalRuns(db, expiredFromRuns).catch(() => {
        logger.warn('agent-proposal expiry: decision log not settled', {
            component: 'agent-proposal-expiry',
            runs: expiredFromRuns.length,
        });
        return 0;
    });

    logger.info('agent-proposal expiry sweep complete', {
        component: 'agent-proposal-expiry',
        scanned: due.length,
        expired,
        backfilled: backfill.count,
        handedBack,
        raced,
    });

    return { scanned: due.length, expired, backfilled: backfill.count, handedBack, raced, runsSettled, deferralsSettled };
}

/**
 * Deferrals still WAITING whose proposal is no longer PENDING: the decision
 * hook failed after the decision committed. Two bounded reads, then the hook
 * per row, which re-reads both under the tenant and claims conditionally, so a
 * heal racing a live hook resumes the run once.
 */
async function healDecidedDeferrals(db: PrismaClient, tenantScope: { tenantId?: string }): Promise<number> {
    const waiting = await db.workflowRunDeferral.findMany({
        // A checkpoint waits on no proposal; its expiry is below.
        where: { ...tenantScope, status: 'WAITING', kind: 'PROPOSAL' },
        select: { tenantId: true, proposalId: true },
        orderBy: { parkedAt: 'asc' },
        take: EXPIRY_BATCH_LIMIT,
    });
    if (waiting.length === 0) return 0;
    const decided = await db.agentProposal.findMany({
        where: {
            id: { in: waiting.flatMap((w) => (w.proposalId ? [w.proposalId] : [])) },
            status: { not: 'PENDING' },
        },
        select: { id: true, tenantId: true },
        take: waiting.length,
    });
    let healed = 0;
    for (const p of decided) {
        const outcome = await settleDeferralForProposal(
            buildSystemContext({ tenantId: p.tenantId, job: 'agent-proposal-expiry', discriminator: p.id }),
            p.id,
        );
        if (outcome === 'RESUMING' || outcome === 'SETTLED_EXPIRED') healed += 1;
    }
    return healed;
}

/**
 * Of the runs whose proposals just expired, stamp the decision rows of those
 * that are FINISHED and hold no other pending proposal (#4896). Two reads and
 * one write, however many runs: no read per run.
 */
async function settleExpiredProposalRuns(
    db: PrismaClient,
    runs: ReadonlyArray<{ tenantId: string; runId: string }>,
): Promise<number> {
    if (runs.length === 0) return 0;
    const runIds = [...new Set(runs.map((r) => r.runId))];
    const [stillPending, finished] = await Promise.all([
        db.agentProposal.findMany({
            where: { runId: { in: runIds }, status: 'PENDING' },
            select: { runId: true },
            distinct: ['runId'],
            take: runIds.length,
        }),
        db.workflowRun.findMany({
            where: { id: { in: runIds }, status: { in: ['COMPLETED', 'FAILED', 'ABORTED'] } },
            select: { id: true, tenantId: true },
            take: runIds.length,
        }),
    ]);
    const waiting = new Set(stillPending.map((r) => r.runId));
    return recordRunsDecisionsUnreviewed(
        db,
        finished.filter((r) => !waiting.has(r.id)).map((r) => ({ tenantId: r.tenantId, runId: r.id })),
    );
}

/**
 * Flow checkpoints (canvas 5.1) still WAITING whose run's window has closed:
 * owner decision 2026-12-10, a checkpoint nobody approved in seven days fails
 * the run. One bounded read, then the settlement per row, which re-reads the
 * run's window under the tenant and claims conditionally, so a resume that
 * came in time keeps its run.
 */
async function expireFlowCheckpoints(db: PrismaClient, tenantScope: { tenantId?: string }, now: Date): Promise<number> {
    const due = await db.workflowRunDeferral.findMany({
        where: {
            ...tenantScope,
            kind: 'CHECKPOINT',
            status: 'WAITING',
            run: { approvalExpiresAt: { lte: now } },
        },
        select: { id: true, tenantId: true, runId: true, stepSeq: true },
        orderBy: { parkedAt: 'asc' },
        take: EXPIRY_BATCH_LIMIT,
    });
    let settled = 0;
    for (const d of due) {
        const outcome = await settleExpiredCheckpoint(
            buildSystemContext({ tenantId: d.tenantId, job: 'agent-proposal-expiry', discriminator: d.id }),
            d,
        );
        if (outcome === 'SETTLED_EXPIRED') settled += 1;
    }
    return settled;
}
