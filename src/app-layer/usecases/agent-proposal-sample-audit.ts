/**
 * THE RETROSPECTIVE SAMPLE AUDIT — reading and answering it.
 *
 * OWASP ASI09. The propose-not-commit queue claims that a human approved every
 * agent-authored write. Nothing in the product tested that claim: every signal
 * it emitted described the SHAPE of the review (how many, how fast, by whom),
 * and a queue rubber-stamped under volume scores perfectly on all of them while
 * manufacturing an auditable record of consent nobody gave.
 *
 * The sampler (`jobs/agent-proposal-sample-audit.ts`) draws a keyed random
 * sample of already-approved proposals; this module is what a second human uses
 * to answer, and what a reader uses to get the number out.
 *
 * ── The one control that makes an answer worth anything ──────────────
 *
 * THE REVIEWER MAY NOT BE THE APPROVER. A retrospective review in which the
 * original approver marks their own approval CONCURRED measures nothing at all
 * — it is the same judgement twice, and it would drive the disagreement rate to
 * zero exactly in the tenants where rubber-stamping is worst, because there the
 * approver is also the only person looking. So `recordSampleAuditOutcome`
 * refuses when the caller is ANY of the proposal's approvers — its recorded
 * `reviewedByUserId` or the holder of any counted `AgentProposalApproval`
 * signature — writes a hash-chained `AUTHZ_DENIED` row, and returns a 403
 * naming the condition and nothing else.
 *
 * READING `reviewedByUserId` ALONE IS NOT ENOUGH, and that was the bug (#5112).
 * Only the FINAL signer of a multi-approver proposal is written there; the
 * earlier signatures live in `AgentProposalApproval`. So the first signer of a
 * two-approver proposal could answer the audit of their own approval, and the
 * sampler draws by status with no `requiredApprovals` filter, so those
 * proposals are in scope by default.
 *
 * That refusal is a 403 rather than a 400 for the reason `refuseExpired` is:
 * it is a statement about who has the authority to answer, not about the shape
 * of the request.
 *
 * ── There is no create seam here, on purpose ─────────────────────────
 *
 * A row is created by the SAMPLER and by nothing else. If a human could open a
 * sample audit on a proposal of their choosing, the sample would stop being a
 * sample: the selection could be steered toward approvals somebody already
 * wanted re-examined, and the rate would describe that choice rather than the
 * queue. Same discipline the JML subsystem states as "each table has exactly
 * one write seam" — see `tests/guards/sample-audit-single-draw-seam.test.ts`
 * for the enforcement.
 */
import { z } from 'zod';
import { AgentSampleAuditOutcome, type Prisma } from '@prisma/client';

import { runInTenantContext, type PrismaTx } from '@/lib/db/rls-middleware';
import { assertCanRead, assertCanWrite } from '@/app-layer/policies/common';
import { withoutClosedProposals } from '@/app-layer/usecases/module-record-visibility';
import { badRequest, forbidden, notFound } from '@/lib/errors/types';
import { appendAuditEntry } from '@/lib/audit';
import {
    SAMPLE_AUDIT_DISSENT_CODES,
    narrowDissentCodes,
    type SampleAuditDissentCode,
} from '@/lib/agentic/proposal-sampling';
import {
    sampleAuditAnswerRefusal,
    sampleAuditSelfReviewBasis,
    type SampleAuditAnswerRefusal,
} from '@/lib/agentic/sample-audit-answerability';
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';

/**
 * The verdicts a human may WRITE.
 *
 * `PENDING` is absent and that is the point: it is the state the sampler
 * creates a row in, never a state a reviewer chooses. Allowing it as an answer
 * would let somebody return a decided row to undecided, which erases a judgement
 * that has already been made and is the only way the disagreement rate could be
 * revised downward after the fact.
 *
 * Derived by subtraction from the live enum, so a verdict added later is
 * writable by default — the same direction `REVIEWABLE_STATUSES` takes in
 * `agent-proposals.ts`, and for the same reason: a new ANSWER nobody remembers
 * to allow is an invisible dead end, whereas a new non-answer nobody remembers
 * to exclude fails the tests that pin this list.
 */
// `as const satisfies`, NOT a `readonly AgentSampleAuditOutcome[]` annotation.
// The annotation widens the element type to the whole union, and
// `z.enum(...).exclude([...])` then subtracts the whole union — leaving `never`,
// so every call site that passes a real verdict fails to typecheck. `satisfies`
// keeps the membership check (a typo here is still an error) while preserving
// the literal type the subtraction needs.
export const NON_ANSWERABLE_OUTCOMES = ['PENDING'] as const satisfies readonly AgentSampleAuditOutcome[];

export const ANSWERABLE_OUTCOMES: AgentSampleAuditOutcome[] = Object.values(
    AgentSampleAuditOutcome,
).filter((o) => !(NON_ANSWERABLE_OUTCOMES as readonly AgentSampleAuditOutcome[]).includes(o));

/**
 * Built by SUBTRACTION from the generated enum rather than from a second list
 * of literals, so `NON_ANSWERABLE_OUTCOMES` above is the only place the
 * exclusion is written down. A hand-typed tuple here would be a second opinion
 * about which verdicts a human may write, and the two would differ on exactly
 * the value somebody added most recently.
 */
const RecordOutcomeSchema = z.object({
    outcome: z.enum(AgentSampleAuditOutcome).exclude([...NON_ANSWERABLE_OUTCOMES]),
    dissentCodes: z.array(z.enum(SAMPLE_AUDIT_DISSENT_CODES)).optional(),
});

export type RecordSampleAuditOutcomeInput = z.infer<typeof RecordOutcomeSchema>;

/**
 * The audits a reader is shown: not one of a proposal about records its module has
 * closed to them (`./module-record-visibility.ts`), which they could not open, so
 * could not judge. It waits for somebody who can.
 */
async function ofShownProposals(db: PrismaTx, ctx: RequestContext): Promise<Prisma.AgentProposalSampleAuditWhereInput> {
    const shown = await withoutClosedProposals(db, ctx);
    return shown.AND ? { proposal: shown } : {};
}

/** The reviewer's queue — open sample audits for this tenant, oldest first. */
export async function listAgentProposalSampleAudits(
    ctx: RequestContext,
    opts: { open?: boolean; take?: number } = {},
) {
    assertCanRead(ctx);
    const take = Math.min(opts.take ?? 50, 200);
    return runInTenantContext(ctx, async (db) =>
        db.agentProposalSampleAudit.findMany({
            where: {
                tenantId: ctx.tenantId,
                ...(opts.open === false ? {} : { outcome: 'PENDING' }),
                ...(await ofShownProposals(db, ctx)),
            },
            // Oldest first — the opposite of every other queue in the product,
            // and deliberate. A sample audit that is never answered is the
            // failure mode here, so the surface has to lead with the one that
            // has waited longest rather than the one that arrived last.
            orderBy: { sampledAt: 'asc' },
            take,
        }),
    );
}

/** One row of the answering queue, as `/agents/review-quality` renders it. */
export type SampleAuditReviewRow = {
    id: string;
    proposalId: string;
    /** What kind of record the approval created — the reviewer's first cue. */
    proposalKind: string;
    /** The agent that proposed it, for the page to resolve to a name. */
    agentId: string | null;
    sampledAt: Date;
    /** When the approval under review was decided. */
    approvedAt: Date | null;
    /**
     * WHO WAS ASKED, which is not who replied — #5738.
     *
     * NULL for three reasons the row cannot tell apart: the proposal had no
     * agent, the agent had no registered owner, or that owner was one of the
     * approvers (#5307). So a reader is told "not assigned" and never a reason
     * the data does not carry.
     */
    assignedToUserId: string | null;
    outcome: AgentSampleAuditOutcome;
    dissentCodes: string[];
    /**
     * Null when THIS caller may answer THIS row; otherwise the first refusal
     * `recordSampleAuditOutcome` would reach, in the write's own order.
     */
    refusal: SampleAuditAnswerRefusal | null;
};

/**
 * The answering queue with a per-row verdict on whether the caller may answer.
 *
 * `listAgentProposalSampleAudits` is the plain read, and the API route serves
 * it. This one exists because a PAGE needs a second thing the plain read cannot
 * give it: whether to offer an Answer control at all. An admin page offers a
 * write only where the server takes it (#4467), and the hardest of the three
 * conditions — the caller approved the proposal under review — is a fact about
 * rows the queue does not contain.
 *
 * SO THE APPROVERS ARE READ AND THE VERDICT IS RETURNED, never the ids. The
 * `reviewedByUserId` and signature rows go into `sampleAuditSelfReviewBasis`
 * and are dropped on the floor; what crosses to the client is a
 * `SampleAuditAnswerRefusal` or null. Who approved a proposal is not this
 * surface's business to show — it is the review-quality report's, which names
 * reviewers deliberately and under its own gate — and a client that held the
 * ids could render a self-review refusal as an accusation naming somebody.
 *
 * It is a separate function rather than an option on the plain read because the
 * extra `select` is a join per row: the API route serves callers who want the
 * queue, and the page is the only caller that needs the verdict.
 */
export async function listSampleAuditsForReview(
    ctx: RequestContext,
    opts: { open?: boolean; take?: number } = {},
): Promise<SampleAuditReviewRow[]> {
    assertCanRead(ctx);
    const take = Math.min(opts.take ?? 50, 200);
    const rows = await runInTenantContext(ctx, async (db) =>
        db.agentProposalSampleAudit.findMany({
            where: {
                tenantId: ctx.tenantId,
                ...(opts.open === false ? {} : { outcome: 'PENDING' }),
                ...(await ofShownProposals(db, ctx)),
            },
            // Oldest first, as the plain read is, and for its reason: an audit
            // nobody ever answers is the failure mode this surface exists to
            // make visible.
            orderBy: { sampledAt: 'asc' },
            take,
            select: {
                id: true,
                proposalId: true,
                sampledAt: true,
                outcome: true,
                dissentCodes: true,
                assignedToUserId: true,
                proposal: {
                    select: {
                        kind: true,
                        agentId: true,
                        reviewedAt: true,
                        reviewedByUserId: true,
                        approvals: {
                            // The same filter the write uses, for the same
                            // reason: a REJECTED signature is not an approval
                            // and a PENDING row records no judgement.
                            where: { outcome: { in: ['ACCEPTED', 'EDITED'] } },
                            select: { approverUserId: true },
                        },
                    },
                },
            },
        }),
    );

    return rows.map((row) => ({
        id: row.id,
        proposalId: row.proposalId,
        proposalKind: row.proposal.kind,
        agentId: row.proposal.agentId,
        sampledAt: row.sampledAt,
        approvedAt: row.proposal.reviewedAt,
        assignedToUserId: row.assignedToUserId,
        outcome: row.outcome,
        dissentCodes: row.dissentCodes,
        refusal: sampleAuditAnswerRefusal({
            canWrite: ctx.permissions.canWrite,
            selfReviewBasis: sampleAuditSelfReviewBasis(
                {
                    reviewedByUserId: row.proposal.reviewedByUserId,
                    countedApproverUserIds: row.proposal.approvals.map(
                        (a) => a.approverUserId,
                    ),
                },
                ctx.userId,
            ),
            alreadyAnswered: row.outcome !== 'PENDING',
        }),
    }));
}

/**
 * THE NUMBER. Concurrence, dissent and indeterminacy over the answered
 * population, plus how much of the drawn sample is still unanswered.
 *
 * `pending` is returned alongside the rate rather than folded into the
 * denominator, because they say different things and only one of them is about
 * the queue's correctness. A rate of 0% over 2 answers and a rate of 0% over
 * 200 are the same number and completely different evidence — so `answered` is
 * returned too, and a caller that renders the percentage without it is
 * rendering a number that cannot be wrong.
 *
 * `disagreementRate` is `null`, never 0, when nothing has been answered. Zero
 * would read as "nobody disagreed", which is the claim a tenant with a perfect
 * record and a tenant nobody ever reviewed both produce — an absence is
 * ambiguous, so it is reported as an absence.
 */
export interface SampleAuditRate {
    sampled: number;
    answered: number;
    pending: number;
    concurred: number;
    dissented: number;
    indeterminate: number;
    /** dissented / answered, or `null` when nothing has been answered. */
    disagreementRate: number | null;
}

export async function getSampleAuditDisagreementRate(
    ctx: RequestContext,
    opts: { sinceDays?: number } = {},
): Promise<SampleAuditRate> {
    assertCanRead(ctx);
    const since = opts.sinceDays
        ? new Date(Date.now() - opts.sinceDays * 24 * 60 * 60 * 1000)
        : undefined;

    const grouped = await runInTenantContext(ctx, (db) =>
        db.agentProposalSampleAudit.groupBy({
            by: ['outcome'],
            where: {
                tenantId: ctx.tenantId,
                ...(since ? { sampledAt: { gte: since } } : {}),
            },
            _count: { _all: true },
        }),
    );

    const countOf = (outcome: AgentSampleAuditOutcome) =>
        grouped.find((g) => g.outcome === outcome)?._count._all ?? 0;

    const pending = countOf('PENDING');
    const concurred = countOf('CONCURRED');
    const dissented = countOf('DISSENTED');
    const indeterminate = countOf('INDETERMINATE');
    const answered = concurred + dissented + indeterminate;

    return {
        sampled: pending + answered,
        answered,
        pending,
        concurred,
        dissented,
        indeterminate,
        disagreementRate: answered === 0 ? null : dissented / answered,
    };
}

/**
 * Answer one sample audit.
 *
 * Refuses, in this order and for these reasons:
 *   1. The caller is an API key, an agent or a job       → 403
 *   2. The audit does not exist in this tenant           → 404
 *   3. The caller approved the proposal being reviewed   → 403 + AUTHZ_DENIED
 *   4. The audit already has an answer                   → 400
 *   5. DISSENTED with no codes, or codes without DISSENT → 400
 *
 * The self-review check sits ABOVE the already-answered check, so an approver
 * who tries to close their own sample audit leaves an `AUTHZ_DENIED` row
 * whether or not somebody else got there first. A refusal that depends on
 * timing is a refusal that is missing from the record exactly when two people
 * raced for it.
 */
export async function recordSampleAuditOutcome(
    ctx: RequestContext,
    id: string,
    input: RecordSampleAuditOutcomeInput,
): Promise<{ id: string; outcome: AgentSampleAuditOutcome }> {
    assertCanWrite(ctx);
    // The figure measures whether a second PERSON agrees with an approval.
    if (!isPersonContext(ctx)) {
        throw forbidden('A sample audit is answered by a person, never by a credential, an agent or a job.', {
            reason: 'NOT_A_PERSON',
        });
    }
    const parsed = RecordOutcomeSchema.parse(input);

    const audit = await runInTenantContext(ctx, async (db) =>
        db.agentProposalSampleAudit.findFirst({
            where: { id, tenantId: ctx.tenantId, ...(await ofShownProposals(db, ctx)) },
            select: {
                id: true,
                outcome: true,
                proposalId: true,
                proposal: {
                    select: {
                        reviewedByUserId: true,
                        /*
                            EVERY COUNTED SIGNATURE, not just the final one (#5112).

                            At the two-approver rung `approveAgentProposal` records
                            each signature in `AgentProposalApproval` and writes only
                            the LAST signer to `AgentProposal.reviewedByUserId`. So a
                            check against that column alone let the FIRST signer of a
                            two-approver proposal answer the retrospective audit of
                            their own approval — on exactly the proposals held to the
                            highest bar, and pushing the ASI09 disagreement rate
                            toward zero there.

                            `outcome` is filtered to the two values the model's own
                            docstring says "count toward the requirement": a REJECTED
                            signature is not an approval (and a rejected proposal is
                            never drawn, since the sampler takes ACCEPTED/EDITED), and
                            a PENDING row records no judgement to be re-made.
                        */
                        approvals: {
                            where: { outcome: { in: ['ACCEPTED', 'EDITED'] } },
                            select: { approverUserId: true },
                        },
                    },
                },
            },
        }),
    );
    if (!audit) throw notFound('Sample audit not found');

    // The caller is barred if they are the recorded final reviewer OR hold any
    // counted signature on the proposal. Both are "the approver" for the purpose
    // of the control; the two are distinguished only in the audit row below, so a
    // reader can tell a single-approver self-review from a first-signer one.
    //
    // The comparison itself lives in `sampleAuditSelfReviewBasis` because the
    // review-quality page has to reach the same verdict to decide whether to
    // offer an Answer control at all (#4467). A second copy of it in the page
    // would be a copy that could forget the FIRST signer, which is the half
    // #5112 added.
    const selfReviewBasis = sampleAuditSelfReviewBasis(
        {
            reviewedByUserId: audit.proposal.reviewedByUserId,
            countedApproverUserIds: audit.proposal.approvals.map((a) => a.approverUserId),
        },
        ctx.userId,
    );
    // Re-derived as a boolean purely so the audit row below keeps naming its
    // two possible values as LITERALS. `tests/guards/no-raw-prompt-logging.ts`
    // counts a field bound to an identifier as a position it cannot analyse, and
    // this refactor was meant to move where the VERDICT is computed, not to make
    // what reaches a hash-chained row any less legible to the scanner that reads
    // that path. The emitted row is byte-identical to the one before it.
    const isFinalReviewer = selfReviewBasis === 'reviewed_by';
    if (selfReviewBasis !== null) {
        await appendAuditEntry({
            tenantId: ctx.tenantId,
            userId: ctx.userId,
            actorType: 'USER',
            entity: 'AgentProposalSampleAudit',
            entityId: audit.id,
            action: 'AUTHZ_DENIED',
            requestId: ctx.requestId,
            detailsJson: {
                category: 'access',
                event: 'authz_denied',
                reason: 'sample_audit_self_review',
                proposalId: audit.proposalId,
                // Which of the two conditions matched. A first-signer refusal
                // and a sole-approver refusal are the same verdict and
                // different facts, and the row is the only place to tell them
                // apart — the 403 names the condition and nothing else.
                basis: isFinalReviewer ? 'reviewed_by' : 'recorded_signature',
            },
            metadataJson: { role: ctx.role, proposalId: audit.proposalId },
        }).catch(() => undefined);
        throw forbidden('sample_audit_self_review');
    }

    if (audit.outcome !== 'PENDING') {
        throw badRequest(`Sample audit is already ${audit.outcome}`);
    }

    const dissentCodes: SampleAuditDissentCode[] = narrowDissentCodes(parsed.dissentCodes ?? []);
    if (parsed.outcome === 'DISSENTED' && dissentCodes.length === 0) {
        throw badRequest('A DISSENTED sample audit must name at least one dissent code');
    }
    if (parsed.outcome !== 'DISSENTED' && dissentCodes.length > 0) {
        throw badRequest('Dissent codes belong only to a DISSENTED sample audit');
    }

    // Conditional claim, same shape as `approveAgentProposal`: exactly one
    // caller can move the row out of PENDING, so two reviewers answering at
    // once cannot both write a verdict.
    const claim = await runInTenantContext(ctx, (db) =>
        db.agentProposalSampleAudit.updateMany({
            where: { id, tenantId: ctx.tenantId, outcome: 'PENDING' },
            data: {
                outcome: parsed.outcome,
                dissentCodes,
                reviewedByUserId: ctx.userId,
                reviewedAt: new Date(),
            },
        }),
    );
    if (claim.count === 0) throw badRequest('Sample audit is no longer pending');

    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: 'USER',
        entity: 'AgentProposalSampleAudit',
        entityId: audit.id,
        action: 'AGENT_PROPOSAL_SAMPLE_AUDIT_RECORDED',
        requestId: ctx.requestId,
        // Codes and ids only. The whole point of recording dissent as a stable
        // vocabulary rather than prose is that this row can be shipped to a
        // SIEM without carrying any of the agent-authored content it is about.
        detailsJson: {
            category: 'access',
            proposalId: audit.proposalId,
            outcome: parsed.outcome,
            dissentCodes,
        },
        metadataJson: { proposalId: audit.proposalId, outcome: parsed.outcome },
    }).catch(() => undefined);

    return { id: audit.id, outcome: parsed.outcome };
}
